import { ArrowUpRight, LayoutGrid, ScanLine, Users } from "lucide-react";

import { getUiText } from "../i18n/ui";
import type { LangCode } from "../store/boxStore";
import { FLEET_URL, ROSTER_URL, RUBBING_URL } from "../utils/site-links";

export type SiteId = "roster" | "fleet" | "rubbing";

export function RelatedTools({
  lang,
  current = "roster",
}: {
  lang: LangCode;
  current?: SiteId;
}) {
  const t = getUiText(lang);

  const items: Array<{
    id: SiteId;
    label: string;
    href: string;
    icon: typeof LayoutGrid;
  }> = [
    { id: "roster", label: t.toolRoster, href: ROSTER_URL, icon: LayoutGrid },
    { id: "fleet", label: t.toolFleet, href: FLEET_URL, icon: Users },
    { id: "rubbing", label: t.toolRubbing, href: RUBBING_URL, icon: ScanLine },
  ];

  return (
    <nav className="related-tools">
      <span className="related-tools__label">{t.relatedToolsLabel}</span>
      <div className="related-tools__list">
        {items.map(({ id, label, href, icon: Icon }) =>
          id === current ? (
            <span
              key={id}
              className="related-tools__item related-tools__item--current"
              aria-current="page"
              title={t.currentSite}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
            </span>
          ) : (
            <a
              key={id}
              className="related-tools__item"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
              <ArrowUpRight
                size={12}
                className="related-tools__arrow"
                aria-hidden="true"
              />
            </a>
          )
        )}
      </div>
    </nav>
  );
}
