"use client";

import Link from "@/components/navbar/NavigationLink";
import { useTranslations } from "next-intl";
import { visibleWorldNavItems, type WorldNavOpts } from "@/components/navbar/worldNavItems";
import { WorldNavBadge } from "@/components/navbar/WorldNavBadge";
import { useOptionalAuthMe } from "@/contexts/AuthDataContext";

export interface WorldDropdownPanelProps extends WorldNavOpts {
  isUKContext?: boolean;
  onClose: () => void;
}

export function WorldDropdownPanel({
  isUKContext: _isUKContext = false,
  countryId = "US",
  cabinetOffice = null,
  myCorporationId = null,
  myCorporationHasGroup = false,
  myUnionId = null,
  unionsEnabled = false,
  settlementCrisisLive = false,
  onClose,
}: WorldDropdownPanelProps) {
  const t = useTranslations("nav");
  const crisisActionCount = useOptionalAuthMe()?.navData?.crisisActionCount ?? 0;

  const items = visibleWorldNavItems({
    countryId,
    cabinetOffice,
    myCorporationId,
    myCorporationHasGroup,
    myUnionId,
    unionsEnabled,
    settlementCrisisLive,
    crisisActionCount,
  });
  const personal = items.filter((i) => i.section === "personal");
  const corporate = items.filter((i) => i.section === "corporate");
  const leaderboard = items.filter((i) => i.section === "leaderboard");
  const main = items.filter((i) => i.section === "main");

  const linkClass =
    "flex items-center gap-2 px-4 py-2.5 text-body text-foreground transition-colors hover:bg-background/60";
  const primaryLinkClass =
    "flex items-center gap-2 px-4 py-2.5 text-body text-primary transition-colors hover:bg-background/60";

  return (
    <div className="py-1">
      {personal.map((item) => (
        <Link
          key={item.id}
          href={item.href}
          onClick={onClose}
          className={linkClass}
          role="menuitem"
        >
          {t(item.labelKey)}
        </Link>
      ))}
      {corporate.length > 0 && (
        <div className="mb-1 border-b border-card-border pb-1">
          <p className="px-4 pt-2 pb-1 text-body-sm font-medium text-muted">
            {t("menus.world.headers.corporate")}
          </p>
          {corporate.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => onClose()}
              className={primaryLinkClass}
              role="menuitem"
            >
              {t(item.labelKey)}
            </Link>
          ))}
        </div>
      )}

      {leaderboard.length > 0 && (
        <div className="mb-1 border-b border-card-border pb-1">
          <div className="flex items-center gap-2 px-4 pt-2 pb-1">
            <p className="text-body-sm font-medium text-muted">
              {t("menus.world.headers.leaderboard")}
            </p>
            <span className="rounded-full bg-warning/15 px-1.5 py-px text-body-sm font-semibold uppercase tracking-wide text-warning">
              Beta
            </span>
          </div>
          {leaderboard.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => onClose()}
              className={linkClass}
              role="menuitem"
            >
              {t(item.labelKey)}
            </Link>
          ))}
        </div>
      )}

      {main.map((item) => (
        <Link
          key={item.id}
          href={item.href}
          onClick={() => onClose()}
          className={
            item.parentId != null ? `${linkClass} ml-3 border-l border-card-border pl-3` : linkClass
          }
          role="menuitem"
        >
          {t(item.labelKey)}
          <WorldNavBadge count={item.badge} />
        </Link>
      ))}
    </div>
  );
}
