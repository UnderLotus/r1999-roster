#!/usr/bin/env python3
"""抓取灰機 Wiki「角色列表」頁的完整角色卡（順序＝顯示順序）。

由 sync-wiki-list.ts 呼叫；透過 stdout 輸出 JSON：
  [
    {
      "id": 314901,                  // variant ID（headicon 檔名，例 314901）
      "name": "双生舞伶",           // 頁面 title（中文名）
      "href": "https://res1999.huijiwiki.com/wiki/%E5%8F%8C%E7%94%9F%E8%88%9E%E4%BC%B6", // 官方 wiki 頁網址
      "rarity": 6                    // data-rare + 1（2～6 星）
    },
    ...
  ]

Cloudflare：res1999.huijiwiki.com 對 api.php 與一般瀏覽器 UA 回 403 challenge，
使用 curl_cffi impersonate=chrome124 模擬 Chrome TLS 指紋繞過。
若 CF 更新挑戰讓 chrome124 失效，往上調 impersonation 版本即可（chrome131 / chrome）。

需要 curl_cffi：
  python3 -m venv .venv && .venv/bin/pip install curl_cffi

失敗時 stderr 輸出原因並退出：
  - exit 3：遠端抓取／Cloudflare challenge／頁面結構異常（< 100 張卡），屬可容錯上游失敗
  - exit 2：缺少 curl_cffi 本機相依
  - exit 1：未預期本機錯誤
"""

import json
import sys

sys.dont_write_bytecode = True

from huiji_list_parser import parse_cards


class UpstreamAcquisitionError(RuntimeError):
    """Expected remote HTTP, challenge, parse, or coverage failure."""


try:
    from curl_cffi import requests as creq
except ImportError:
    print("缺少 curl_cffi：請執行 .venv/bin/pip install curl_cffi", file=sys.stderr)
    sys.exit(2)

LIST_URL = "https://res1999.huijiwiki.com/index.php?title=%E8%A7%92%E8%89%B2%E5%88%97%E8%A1%A8"
IMPERSONATIONS = ["chrome124", "chrome131", "chrome"]
CHALLENGE_MARKERS = (
    "Just a moment",
    "cf-chl-",
    "Checking your browser",
    "Attention Required! | Cloudflare",
)


def fetch_cards() -> list[dict[str, object]]:
    failures: list[str] = []
    for imp in IMPERSONATIONS:
        try:
            resp = creq.get(LIST_URL, impersonate=imp, timeout=30)
        except Exception as exc:  # noqa: BLE001
            failures.append(f"{imp}: {exc}")
            continue
        if resp.status_code != 200:
            failures.append(f"{imp}: HTTP {resp.status_code}")
            continue
        if any(marker in resp.text[:8192] for marker in CHALLENGE_MARKERS):
            failures.append(f"{imp}: Cloudflare challenge")
            continue
        cards = parse_cards(resp.text)
        if len(cards) < 100:
            failures.append(f"{imp}: 僅取得 {len(cards)} 張卡")
            continue
        return cards
    raise UpstreamAcquisitionError("所有 impersonation 均失敗：" + "; ".join(failures))


def main() -> None:
    cards = fetch_cards()
    print(json.dumps(cards, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except UpstreamAcquisitionError as error:
        print(str(error), file=sys.stderr)
        sys.exit(3)
    except Exception as error:  # noqa: BLE001
        print(str(error), file=sys.stderr)
        sys.exit(1)