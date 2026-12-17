/**
 * 灰機 Wiki 角色列表即時同步（全自動排序來源）。
 *
 * 1. 以 curl_cffi（chrome124 impersonation）抓取灰機「角色列表」頁，
 *    取得全部角色的「顯示順序 + 頁面網址」（fetch-huiji-list.py）
 * 2. 對 characters.json 中出現於列表的角色：
 *    - 寫入 source.pageUrl（wiki 正式網址，冪等）
 *    - 標記臨時欄位 _wikiIndex（列表中的順序）
 * 3. recalculateReleaseOrder() 以 _wikiIndex 重排（灰機線 = 即時列表序）
 * 4. 清理臨時欄位並寫回
 *
 * 不在列表中的角色不處理：有 pageUrl 者留在 wiki 線（既有順序排尾），
 * 無 pageUrl 者依 tier2/3 規則，累計並警告。
 * 遠端抓取失敗（HTTP 403 / Cloudflare challenge / < 100 張卡）→ 警告並保留既有
 * characters.json 排序與 pageUrl，不中斷更新流程；本機環境／檔案錯誤仍直接失敗退出。
 *
 * 先決條件：.venv/bin/python + curl_cffi（見 maintenance.md）。
 *
 * 執行：npm run sync:wiki
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createVariantIdentityCatalog } from "../src/domain/variant-identity";
import type { Character } from "./types";
import { recalculateReleaseOrder } from "./recalculate-order";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_FILE = path.join(ROOT, "src/data/characters.json");
const PYTHON = path.join(ROOT, ".venv", "bin", "python");
const HELPER = path.join(__dirname, "fetch-huiji-list.py");

export interface WikiCard {
  id: number; // variant ID（headicon 檔名，例 314901）
  name: string;
  href: string;
  rarity: number; // Huiji data-rare + 1（2～6）
}

export interface WikiMappingResult {
  indexed: number;
  pageUrlUpdated: number;
  pageUrlKept: number;
  rarityUpdated: number;
  notInWiki: string[];
}

/**
 * 將灰機列表套用到 characters：更新 source.pageUrl 並標記臨時 _wikiIndex。
 * 直接修改傳入的 characters（與 name policy 相同的 caller-mutation 慣例）。
 */
export function applyWikiMapping(
  characters: Character[],
  cards: WikiCard[]
): WikiMappingResult {
  const identity = createVariantIdentityCatalog(characters);
  const cardByBaseId = new Map<number, { card: WikiCard; index: number }>();
  for (let index = 0; index < cards.length; index++) {
    const card = cards[index];
    if (!Number.isInteger(card.rarity) || card.rarity < 2 || card.rarity > 6) {
      throw new Error(`invalid Wiki rarity ${String(card.rarity)} for variant ${card.id}`);
    }
    const owner = identity.getCharacterByVariantId(String(card.id));
    if (!owner) continue;
    cardByBaseId.set(owner.baseId, { card, index });
  }
  let indexed = 0;
  let pageUrlUpdated = 0;
  let pageUrlKept = 0;
  let rarityUpdated = 0;
  const notInWiki: string[] = [];
  for (const ch of characters) {
    const match = cardByBaseId.get(ch.baseId);
    if (!match) {
      notInWiki.push(ch.id);
      continue;
    }
    const { card, index } = match;
    ch._wikiIndex = index;
    indexed++;
    if (ch.source?.pageUrl !== card.href) {
      // 既有 source 欄位（imageUrl 等）需保留；新 pageUrl 必須最後寫入，
      // 否則會被 spread 展開的舊 pageUrl 蓋掉（更新静默失敗）。
      ch.source = { ...ch.source, pageUrl: card.href };
      pageUrlUpdated++;
    } else {
      pageUrlKept++;
    }
    if (ch.rarity === undefined) {
      ch.rarity = card.rarity;
      rarityUpdated++;
    }
  }
  return { indexed, pageUrlUpdated, pageUrlKept, rarityUpdated, notInWiki };
}

export class HuijiUpstreamError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "HuijiUpstreamError";
  }
}

export interface SyncWikiOutcome {
  status: "updated" | "retained";
  reason?: string;
  indexed?: number;
  pageUrlUpdated?: number;
  pageUrlKept?: number;
  rarityUpdated?: number;
  moved?: number;
}

function childExitCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function loadJSON<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf-8")) as T;
}

async function fetchHuijiCardsDefault(retryDelayMs = 3000): Promise<WikiCard[]> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = execFileSync(PYTHON, [HELPER], {
        encoding: "utf-8",
        maxBuffer: 16 * 1024 * 1024,
      });
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) {
          throw new HuijiUpstreamError("灰機回傳格式非陣列");
        }
        return parsed as WikiCard[];
      } catch (parseErr) {
        if (parseErr instanceof HuijiUpstreamError) throw parseErr;
        throw new HuijiUpstreamError(
          `灰機回傳 JSON 解析失敗：${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
          { cause: parseErr }
        );
      }
    } catch (err) {
      // fetch-huiji-list.py reserves exit 3 for remote HTTP/challenge/coverage failures.
      // Missing dependencies (exit 2) and unhandled Python errors (exit 1) remain fatal.
      const isUpstream = err instanceof HuijiUpstreamError || childExitCode(err) === 3;
      if (!isUpstream) throw err;
      lastError = err;
      const detail = err instanceof Error ? err.message : String(err);
      if (attempt === 1) {
        console.warn(`⚠ 第 ${attempt} 次抓取失敗（${detail}），${retryDelayMs / 1000} 秒後重試...`);
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new HuijiUpstreamError(detail, { cause: lastError });
}

export async function syncWikiCharactersFile(
  dataFile: string,
  acquireCards: () => Promise<WikiCard[]>
): Promise<SyncWikiOutcome> {
  // Validate local characters.json before touching remote so local corruption stays fatal.
  const characters = loadJSON<Character[]>(dataFile);

  let cards: WikiCard[];
  try {
    cards = await acquireCards();
    if (!Array.isArray(cards) || cards.length < 100) {
      throw new HuijiUpstreamError(
        `解析異常：僅取得 ${Array.isArray(cards) ? cards.length : 0} 張卡`
      );
    }
  } catch (err) {
    if (!(err instanceof HuijiUpstreamError)) throw err;
    console.warn(
      `⚠ 灰機列表抓取失敗，保留既有 characters.json 排序與 pageUrl（不中斷更新流程）：${err.message}`
    );
    return { status: "retained", reason: err.message };
  }

  console.log(`  列表共 ${cards.length} 名角色`);

  const { indexed, pageUrlUpdated, pageUrlKept, rarityUpdated, notInWiki } =
    applyWikiMapping(characters, cards);
  if (notInWiki.length > 0) {
    console.warn(
      `⚠ ${notInWiki.length} 名不在灰機列表中` +
        `（有 pageUrl 者保留既有順序排於 wiki 線後段）：` +
        notInWiki.join("、")
    );
  }

  const before = new Map(characters.map((c) => [c.id, c.releaseOrder]));
  const ordered = recalculateReleaseOrder(characters);
  let moved = 0;
  for (const c of ordered) {
    if (before.get(c.id) !== c.releaseOrder) moved++;
  }

  for (const c of ordered) {
    delete c._kbId;
    delete c._wikiIndex;
  }
  writeFileSync(dataFile, JSON.stringify(ordered, null, 2) + "\n", "utf-8");

  console.log(`\n=== 摘要 ===`);
  console.log(`已索引: ${indexed}/${characters.length}`);
  console.log(`pageUrl 更新: ${pageUrlUpdated}，維持不變: ${pageUrlKept}`);
  console.log(`rarity 補齊: ${rarityUpdated}`);
  console.log(`排序變動: ${moved} 名（以灰機即時列表序為準）`);

  return {
    status: "updated",
    indexed,
    pageUrlUpdated,
    pageUrlKept,
    rarityUpdated,
    moved,
  };
}

async function main(): Promise<void> {
  console.log("灰機列表同步\n");

  if (!existsSync(PYTHON)) {
    console.error(
      `✗ 找不到 ${PYTHON}\n` +
        "  請先建立 venv 並安裝 curl_cffi（.venv/bin/pip install curl_cffi），" +
        "詳見 maintenance.md"
    );
    process.exit(1);
  }
  if (!existsSync(DATA_FILE)) {
    console.error(`✗ ${DATA_FILE} 不存在`);
    process.exit(1);
  }

  console.log("→ 抓取灰機角色列表（curl_cffi chrome124 impersonation）...");
  await syncWikiCharactersFile(DATA_FILE, () => fetchHuijiCardsDefault());
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error("sync:wiki failed:", err);
    process.exit(1);
  });
}