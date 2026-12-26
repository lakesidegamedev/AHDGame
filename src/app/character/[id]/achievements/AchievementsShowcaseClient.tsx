"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { AchievementIcon } from "@/lib/utils/achievementIcons";
import { getRarityStyle, type RarityTier } from "@/lib/utils/achievementRarity";
import { fetchJson } from "@/lib/observability/fetchJson";
import { Avatar } from "@/components/Avatar";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { LocalTime } from "@/components/time/LocalTime";

interface Progress {
  current: number;
  target: number;
}

interface AchievementItem {
  id: string;
  slug?: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  earnedAt: string | null;
  /** Earlier character's name when earned under a different name. */
  earnedAs?: string | null;
  /** Character on the account that earned the achievement. */
  earnedBy?: string | null;
  rarity: number;
  earned: boolean;
  isHidden: boolean;
  order: number;
  progress: Progress | null;
}

interface RecentHolder {
  name: string;
  earnedAt: string;
}

function EarnedAttributionNote({
  item,
  className,
}: {
  item: Pick<AchievementItem, "earned" | "earnedAs" | "earnedBy" | "earnedAt">;
  className: string;
}) {
  const t = useTranslations("profile.achievements");
  if (!item.earned) return null;

  const who = item.earnedAs
    ? t("earnedAs", { name: item.earnedAs })
    : item.earnedBy
      ? t("earnedBy", { name: item.earnedBy })
      : t("accountAward");

  return (
    <p className={className}>
      {who}
      {item.earnedAt && (
        <span className="font-normal text-muted">
          {" · "}
          <LocalTime value={item.earnedAt} options={{ dateStyle: "medium" }} />
        </span>
      )}
    </p>
  );
}

const CATEGORIES = ["special", "election", "legislation", "action", "social", "milestone"];
const LABELS: Record<string, string> = {
  special: "Special",
  election: "Elections",
  legislation: "Legislation",
  action: "Actions",
  social: "Social",
  milestone: "Milestones",
};

export function AchievementsShowcaseClient({
  characterId,
  characterName,
  avatarUrl,
  borderKey,
  tintColor,
}: {
  characterId: string;
  characterName: string;
  avatarUrl?: string | null;
  borderKey?: string | null;
  tintColor?: string | null;
}) {
  const [items, setItems] = useState<AchievementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [selected, setSelected] = useState<AchievementItem | null>(null);
  const [holders, setHolders] = useState<RecentHolder[]>([]);
  const [holdersLoading, setHoldersLoading] = useState(false);

  useEffect(() => {
    fetchJson<{ allAchievements: AchievementItem[] }>(
      `/api/characters/${characterId}/achievements`,
      { feature: "achievement-showcase" }
    )
      .then((result) => setItems(result?.allAchievements ?? []))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [characterId]);

  const earned = items.filter((item) => item.earned);
  const completion = items.length ? Math.round((earned.length / items.length) * 100) : 0;
  const rarityCounts = useMemo(() => {
    const counts: Record<RarityTier, number> = {
      legendary: 0,
      epic: 0,
      rare: 0,
      uncommon: 0,
      common: 0,
    };
    earned.forEach((item) => counts[getRarityStyle(item.rarity).tier]++);
    return counts;
  }, [earned]);
  const nearlyThere = items
    .filter((item) => !item.earned && !item.isHidden && item.progress?.target)
    .sort(
      (a, b) =>
        (b.progress?.current ?? 0) / (b.progress?.target ?? 1) -
        (a.progress?.current ?? 0) / (a.progress?.target ?? 1)
    )
    .slice(0, 6);

  function openAchievement(item: AchievementItem) {
    if (!item.earned && item.isHidden) return;
    setSelected(item);
    setHolders([]);
    setHoldersLoading(true);
    fetchJson<{ holders: RecentHolder[] }>(`/api/achievements/${item.id}/recent-holders`, {
      feature: "achievement-recent-holders",
    })
      .then((result) => setHolders(result?.holders ?? []))
      .catch(() => setHolders([]))
      .finally(() => setHoldersLoading(false));
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6">
        <div className="rounded-2xl border border-card-border bg-card p-6 sm:p-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
            <Skeleton className="h-24 w-24 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-8 w-72" />
              <Skeleton className="h-4 w-56" />
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <CardSkeleton key={i} className="space-y-2">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-4 w-full" />
            </CardSkeleton>
          ))}
        </div>
      </main>
    );
  }

  const visibleCategories =
    activeCategory === "all" ? CATEGORIES : CATEGORIES.filter((cat) => cat === activeCategory);

  return (
    <main className="mx-auto max-w-7xl space-y-10 px-4 py-8 sm:px-6">
      <section className="overflow-hidden rounded-2xl border border-card-border bg-card shadow-panel">
        <div className="flex flex-col gap-6 p-6 sm:flex-row sm:items-center sm:p-8">
          <Avatar
            url={avatarUrl}
            name={characterName}
            size="h-24 w-24"
            borderKey={borderKey}
            tintColor={tintColor}
          />
          <div className="min-w-0 flex-1">
            <p className="text-body-sm font-medium text-primary">Achievement showcase</p>
            <h1 className="mt-1 text-display text-foreground">
              {characterName}&apos;s achievements
            </h1>
            <p className="mt-2 text-muted">
              {earned.length} of {items.length} earned across your account, {completion}% complete
            </p>
          </div>
          <div className="grid grid-cols-5 gap-2">
            {(Object.keys(rarityCounts) as RarityTier[]).map((tier) => (
              <div
                key={tier}
                className="rounded-lg border border-card-border bg-card-elevated p-2 text-center"
              >
                <div className="font-mono text-heading font-bold tabular-nums text-foreground">
                  {rarityCounts[tier]}
                </div>
                <div className="text-body-sm capitalize text-muted">{tier}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="h-2 bg-track">
          <div className="h-full bg-primary" style={{ width: `${completion}%` }} />
        </div>
      </section>

      {nearlyThere.length > 0 && (
        <section>
          <h2 className="text-heading text-foreground">Nearly there</h2>
          <p className="mt-1 text-body text-muted">The closest achievements still in reach.</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {nearlyThere.map((item) => {
              const progress = item.progress!;
              const percent = Math.min(100, (progress.current / progress.target) * 100);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openAchievement(item)}
                  className="rounded-lg border border-card-border bg-card p-4 text-left card-hover"
                >
                  <div className="flex items-center gap-3">
                    <AchievementIcon
                      name={item.icon}
                      slug={item.slug}
                      className="h-9 w-9 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex justify-between gap-3">
                        <span className="font-semibold text-foreground">{item.name}</span>
                        <span className="text-body-sm tabular-nums text-muted">
                          {progress.current}/{progress.target}
                        </span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-track">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div
        role="tablist"
        aria-label="Filter achievements by category"
        className="flex gap-5 overflow-x-auto border-b border-card-border"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeCategory === "all"}
          onClick={() => setActiveCategory("all")}
          className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
            activeCategory === "all"
              ? "border-primary text-foreground"
              : "border-transparent text-muted hover:text-foreground"
          }`}
        >
          <span>All</span>
          <span className="font-mono text-body-sm tabular-nums text-muted">
            {earned.length}/{items.length}
          </span>
        </button>
        {CATEGORIES.map((category) => {
          const catItems = items.filter((item) => item.category === category);
          if (!catItems.length) return null;
          const catEarned = catItems.filter((item) => item.earned).length;
          const active = activeCategory === category;
          return (
            <button
              key={category}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveCategory(category)}
              className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-1 pb-2.5 pt-1 text-body font-medium transition-colors ${
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
            >
              <span>{LABELS[category]}</span>
              <span className="font-mono text-body-sm tabular-nums text-muted">
                {catEarned}/{catItems.length}
              </span>
            </button>
          );
        })}
      </div>

      {visibleCategories.map((category) => {
        const categoryItems = items
          .filter((item) => item.category === category)
          .sort((a, b) => a.order - b.order);
        if (!categoryItems.length) return null;
        return (
          <section key={category}>
            <h2 className="text-heading text-foreground">{LABELS[category]}</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {categoryItems.map((item) => {
                const hidden = !item.earned && item.isHidden;
                const rarity = getRarityStyle(item.rarity);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openAchievement(item)}
                    disabled={hidden}
                    className={`relative rounded-xl border border-card-border bg-card p-5 text-left ${
                      hidden ? "cursor-default opacity-50" : "card-hover"
                    }`}
                  >
                    <div className={`flex gap-4 ${item.earned ? "" : "opacity-60 grayscale"}`}>
                      <div className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-card-border/60 bg-card-elevated">
                        {hidden ? (
                          <AchievementIcon name="pixel_hidden_mystery" className="h-11 w-11" />
                        ) : (
                          <AchievementIcon
                            name={item.icon}
                            slug={item.slug}
                            className="h-11 w-11"
                          />
                        )}
                        {!item.earned && !hidden && (
                          <Lock className="absolute bottom-1 right-1 h-4 w-4 text-muted" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-body-lg font-semibold text-foreground">
                          {hidden ? "???" : item.name}
                        </h3>
                        <p className="mt-1 text-body-sm text-muted">
                          {hidden ? "Hidden achievement" : item.description}
                        </p>
                        <EarnedAttributionNote
                          item={item}
                          className="mt-1.5 text-body-sm font-medium text-foreground"
                        />
                        <p
                          className="mt-2 text-body-sm font-semibold"
                          style={{ color: rarity.borderColor }}
                        >
                          {item.rarity.toFixed(1)}% of player accounts have this, {rarity.label}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}

      <Modal
        open={selected !== null}
        title={selected?.name ?? "Achievement"}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <div>
            <div className="flex items-start gap-4">
              <div
                className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-card-border bg-card-elevated ${
                  selected.earned ? "" : "opacity-60 grayscale"
                }`}
              >
                <AchievementIcon name={selected.icon} slug={selected.slug} className="h-12 w-12" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-body text-muted">{selected.description}</p>
                <p className="mt-1 text-body-sm text-muted">
                  {selected.rarity.toFixed(1)}% of player accounts ·{" "}
                  {getRarityStyle(selected.rarity).label}
                </p>
                <EarnedAttributionNote
                  item={selected}
                  className="mt-2 text-body font-medium text-foreground"
                />
              </div>
            </div>
            <h3 className="mt-5 font-semibold text-foreground">Recently unlocked by</h3>
            {holdersLoading ? (
              <p className="mt-2 text-body-sm text-muted">Loading...</p>
            ) : holders.length ? (
              <ul className="mt-2 divide-y divide-card-border">
                {holders.map((holder) => (
                  <li
                    key={`${holder.name}-${holder.earnedAt}`}
                    className="flex justify-between py-2 text-body-sm"
                  >
                    <span className="text-foreground">{holder.name}</span>
                    <span className="text-muted">
                      <LocalTime value={holder.earnedAt} options={{ dateStyle: "medium" }} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-body-sm text-muted">No recent holders found.</p>
            )}
          </div>
        )}
      </Modal>
    </main>
  );
}
