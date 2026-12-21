"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { getRarityStyle } from "@/lib/utils/achievementRarity";
import { fetchJson } from "@/lib/observability/fetchJson";
import { AchievementIcon } from "@/lib/utils/achievementIcons";
import { Modal } from "@/components/ui";
import { LocalTime } from "@/components/time/LocalTime";
import { SectionHeader } from "@/app/profile/components/ProfileMeters";
import { PROFILE_LINK_CLASS } from "@/app/profile/components/profileStyles";

interface AchievementItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  earnedAt: string | null;
  /** Earlier character's name when earned under a different name. */
  earnedAs?: string | null;
  /** Name of whichever character on the account earned the achievement. */
  earnedBy?: string | null;
  rarity: number;
  isHighlighted: boolean;
  earned: boolean;
  isHidden: boolean;
  order: number;
}

interface ProfileAchievementsProps {
  characterId: string;
  characterHref: string;
  isOwnProfile: boolean;
}

const CATEGORY_LABELS: Record<string, string> = {
  special: "Special",
  action: "Actions",
  election: "Elections",
  legislation: "Legislation",
  social: "Social",
  milestone: "Milestones",
};

const CATEGORY_ORDER = ["special", "election", "legislation", "action", "social", "milestone"];

function EarnedAttribution({
  achievement,
  className,
}: {
  achievement: Pick<AchievementItem, "earned" | "earnedAs" | "earnedBy" | "earnedAt">;
  className: string;
}) {
  const t = useTranslations("profile.achievements");
  if (!achievement.earned) return null;

  if (achievement.earnedAs) {
    return <p className={className}>{t("earnedAs", { name: achievement.earnedAs })}</p>;
  }
  if (achievement.earnedBy) {
    return <p className={className}>{t("earnedBy", { name: achievement.earnedBy })}</p>;
  }
  if (achievement.earnedAt && achievement.earnedBy === null) {
    return <p className={className}>{t("accountAward")}</p>;
  }
  return null;
}

/** Labeled 8-bit badge tile, used in both the showcase and the expanded view. */
function AchievementTile({
  achievement,
  onSelect,
}: {
  achievement: AchievementItem;
  onSelect: (achievement: AchievementItem) => void;
}) {
  const rarity = getRarityStyle(achievement.rarity);
  const locked = !achievement.earned;
  const hidden = locked && achievement.isHidden;

  return (
    <button
      type="button"
      onClick={() => {
        if (!hidden) onSelect(achievement);
      }}
      disabled={hidden}
      className={`group relative flex w-24 flex-col items-center gap-1.5 text-center ${
        hidden ? "cursor-default" : "cursor-pointer"
      }`}
    >
      {/* Tooltip */}
      {!hidden && (
        <div className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2 hidden w-52 max-w-[calc(100vw-2rem)] -translate-x-1/2 group-hover:block">
          <div className="rounded-md border border-card-border bg-card-elevated px-3 py-2.5 text-center shadow-lg">
            <p className="mb-0.5 text-body-sm font-semibold text-foreground">{achievement.name}</p>
            <p className="text-body-sm leading-relaxed text-muted">{achievement.description}</p>
            {!locked && (
              <p className="mt-1.5 text-body-sm text-muted">
                {rarity.label}
                {achievement.rarity > 0 && <span> · {achievement.rarity.toFixed(1)}%</span>}
              </p>
            )}
            <EarnedAttribution
              achievement={achievement}
              className="mt-1 text-body-sm font-medium text-foreground"
            />
            {achievement.earnedAt && (
              <p className="mt-0.5 text-body-sm text-muted">
                <LocalTime
                  value={achievement.earnedAt}
                  options={{ month: "short", day: "numeric", year: "numeric" }}
                />
              </p>
            )}
          </div>
        </div>
      )}

      {/* 8-bit badge frame */}
      <div
        className={`relative flex h-14 w-14 items-center justify-center rounded-md border border-card-border transition-transform group-hover:scale-105 ${
          locked ? "bg-card text-muted opacity-50 grayscale" : "bg-card-elevated text-foreground"
        }`}
      >
        {hidden ? (
          <AchievementIcon name="pixel_hidden_mystery" className="h-9 w-9 opacity-75" />
        ) : (
          <AchievementIcon name={achievement.icon} slug={achievement.slug} className="h-9 w-9" />
        )}
        {locked && !hidden && <Lock className="absolute bottom-1 right-1 h-3 w-3" />}
      </div>

      {/* Name */}
      <p
        className={`line-clamp-2 w-full text-center text-body-sm font-medium leading-tight ${
          locked ? "text-muted/60" : "text-foreground"
        }`}
      >
        {hidden ? "???" : achievement.name}
      </p>

      {/* Rarity + earning character & date when unlocked */}
      {!locked && (
        <div className="w-full space-y-0.5 text-body-sm leading-tight text-muted">
          <p>{rarity.label}</p>
          {(achievement.earnedAs ?? achievement.earnedBy) && (
            <p className="truncate text-[11px] font-medium text-foreground/80">
              {achievement.earnedAs ?? achievement.earnedBy}
            </p>
          )}
          {achievement.earnedAt && (
            <p className="text-[11px] text-muted">
              <LocalTime
                value={achievement.earnedAt}
                options={{ month: "short", day: "numeric", year: "numeric" }}
              />
            </p>
          )}
        </div>
      )}
    </button>
  );
}

export function ProfileAchievements({
  characterId,
  characterHref,
  isOwnProfile,
}: ProfileAchievementsProps) {
  const t = useTranslations("profile.achievements");
  const [highlighted, setHighlighted] = useState<AchievementItem[]>([]);
  const [allAchievements, setAllAchievements] = useState<AchievementItem[]>([]);
  const [totalEarned, setTotalEarned] = useState(0);
  const [totalAchievements, setTotalAchievements] = useState(0);
  const [accountTotalEarned, setAccountTotalEarned] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<AchievementItem | null>(null);

  useEffect(() => {
    fetchJson<{
      highlighted?: AchievementItem[];
      allAchievements?: AchievementItem[];
      totalEarned?: number;
      totalAchievements?: number;
      accountTotalEarned?: number;
    } | null>(`/api/characters/${characterId}/achievements`, {
      feature: "profile-achievements",
    })
      .then((data) => {
        if (data) {
          setHighlighted(
            (data.highlighted ?? []).map((h: AchievementItem) => ({
              ...h,
              earned: true,
              isHidden: false,
              order: 0,
            }))
          );
          setAllAchievements(data.allAchievements ?? []);
          setTotalEarned(data.totalEarned ?? 0);
          setTotalAchievements(data.totalAchievements ?? 0);
          setAccountTotalEarned(data.accountTotalEarned ?? 0);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [characterId]);

  const earnedAchievements = allAchievements.filter((a) => a.earned);

  // Showcase: highlighted first, then earned achievements up to 8 visible tiles.
  const showcaseItems: AchievementItem[] = (() => {
    if (highlighted.length > 0) {
      const rest = earnedAchievements
        .filter((a) => !highlighted.some((h) => h.id === a.id))
        .slice(0, Math.max(0, 8 - highlighted.length));
      return [...highlighted, ...rest].slice(0, 8);
    }
    return earnedAchievements.slice(0, 8);
  })();

  const grouped = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    label: CATEGORY_LABELS[cat] ?? cat,
    items: allAchievements.filter((a) => a.category === cat).sort((a, b) => a.order - b.order),
    earnedCount: allAchievements.filter((a) => a.category === cat && a.earned).length,
    totalCount: allAchievements.filter((a) => a.category === cat).length,
  })).filter((g) => g.items.length > 0);

  const earnedShown = allAchievements.length > 0 ? earnedAchievements.length : totalEarned;
  const pct = totalAchievements > 0 ? (earnedShown / totalAchievements) * 100 : 0;

  return (
    <section>
      <SectionHeader
        action={
          isOwnProfile && earnedShown > 0 ? (
            <Link href="/settings#achievements" className={`text-body-sm ${PROFILE_LINK_CLASS}`}>
              {t("editHighlights")}
            </Link>
          ) : undefined
        }
      >
        {t("title")}
      </SectionHeader>

      {loading ? (
        <div className="flex flex-wrap gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-24 w-24 flex-none animate-pulse rounded-md bg-card-elevated"
            />
          ))}
        </div>
      ) : (
        <>
          {totalAchievements === 0 ? (
            <p className="text-body text-muted">{t("none")}</p>
          ) : !expanded ? (
            /* Showcase: labeled tile grid */
            showcaseItems.length === 0 ? (
              <p className="text-body text-muted">{t("noneEarned")}</p>
            ) : (
              <div className="flex flex-wrap gap-4">
                {showcaseItems.map((a) => (
                  <AchievementTile key={a.id} achievement={a} onSelect={setSelected} />
                ))}
              </div>
            )
          ) : (
            /* Expanded: categorized tile grid */
            <div className="space-y-6">
              {grouped.map((group) => (
                <div key={group.category}>
                  <div className="mb-2 flex items-baseline justify-between gap-2 border-b border-card-border/60 pb-1">
                    <span className="text-body-sm font-medium text-foreground">{group.label}</span>
                    <span className="text-body-sm tabular-nums text-muted">
                      {group.earnedCount}/{group.totalCount}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-4 pt-2">
                    {group.items.map((a) => (
                      <AchievementTile key={a.id} achievement={a} onSelect={setSelected} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Footer */}
          <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="flex min-w-[12rem] flex-1 items-center gap-3">
              <div className="h-1 flex-1 bg-card-border/60" aria-hidden>
                <div className="h-full bg-foreground/60" style={{ width: `${pct}%` }} />
              </div>
              <span className="shrink-0 text-body-sm tabular-nums text-muted">
                {earnedShown}/{totalAchievements}
              </span>
              {accountTotalEarned > earnedShown && (
                <span className="text-body-sm text-muted">
                  {t("scopeNote", { account: accountTotalEarned })}
                </span>
              )}
            </div>
            <div className="flex gap-4">
              <Link
                href={`${characterHref}/achievements`}
                className={`text-body-sm ${PROFILE_LINK_CLASS}`}
              >
                {t("viewAll")}
              </Link>
              <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                className="text-body-sm font-medium text-muted transition-colors hover:text-foreground"
              >
                {expanded ? t("showLess") : t("quickPeek")}
              </button>
            </div>
          </div>
        </>
      )}

      <Modal
        open={selected !== null}
        title={selected?.name ?? t("title")}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex items-start gap-4">
              <div
                className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-md border border-card-border bg-card-elevated ${
                  selected.earned ? "" : "opacity-60 grayscale"
                }`}
              >
                <AchievementIcon name={selected.icon} slug={selected.slug} className="h-12 w-12" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-body text-muted">{selected.description}</p>
                <p className="text-body-sm text-muted">
                  {getRarityStyle(selected.rarity).label}
                  {selected.rarity > 0 ? ` · ${selected.rarity.toFixed(1)}%` : ""}
                </p>
              </div>
            </div>

            {selected.earned && (
              <div className="rounded-md border border-card-border bg-card px-3 py-2 text-body-sm">
                <EarnedAttribution achievement={selected} className="font-medium text-foreground" />
                {selected.earnedAt && (
                  <p className="text-muted">
                    <LocalTime value={selected.earnedAt} options={{ dateStyle: "medium" }} />
                  </p>
                )}
              </div>
            )}

            <div className="pt-1">
              <Link
                href={`${characterHref}/achievements`}
                className={`text-body-sm ${PROFILE_LINK_CLASS}`}
                onClick={() => setSelected(null)}
              >
                {t("viewAll")}
              </Link>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}
