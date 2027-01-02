"use client";

import { HealthRing } from "./HealthRing";
import { catIcon, CATEGORY_ICON } from "./catIcon";
import { categoryRollup } from "./categoryRollup";
import { useWorldFlags } from "@/hooks/useWorldFlags";

interface CategoryEntry {
  id: string;
  name: string;
}

interface CategoryHealthOverviewProps {
  /** Ordered category list (id + display name). */
  categories: CategoryEntry[];
  /** National category summaries keyed by category id. */
  data: Record<string, Record<string, { populationWeightedAverage: number }>>;
  countryId: string;
  activeCategory: string;
  onSelect: (categoryId: string) => void;
  /** "National roll-up" vs "This region's standing". */
  scopeNote: string;
}

/** At-a-glance ring grid across all categories; selecting opens a category. */
export function CategoryHealthOverview({
  categories,
  data,
  countryId,
  activeCategory,
  onSelect,
  scopeNote,
}: CategoryHealthOverviewProps) {
  const { preset, currentYear, startingYear, incomeBandIndexByCountry, incomeStartVintages } =
    useWorldFlags();
  // Live year for era-aware score bands; null while the flag is off.
  const eraYear = currentYear;
  const incomeIndex = eraYear != null ? (incomeBandIndexByCountry?.[countryId] ?? null) : null;
  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-body font-semibold text-foreground">Category health overview</h2>
          <p className="text-body-sm text-muted">
            {scopeNote} across all {categories.length} categories. Select a category to inspect its
            metrics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
          <span className="inline-flex items-center gap-1 rounded-full border border-card-border bg-card-muted px-2.5 py-0.5">
            <span className="font-semibold text-success">↑ Strong</span>
            <span>·</span>
            <span className="font-semibold text-error">↓ Weak</span>
            <span>·</span>
            <span>Total metrics</span>
          </span>
          <span className="rounded-full border border-card-border bg-card-muted px-2.5 py-0.5 font-mono font-semibold tabular-nums text-muted">
            {categories.length} categories
          </span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {categories.map((cat) => {
          const rollup = categoryRollup(
            data[cat.id] ?? {},
            countryId,
            preset,
            eraYear,
            incomeIndex,
            startingYear,
            incomeStartVintages
          );
          const active = activeCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelect(cat.id)}
              aria-pressed={active}
              aria-label={`Open ${cat.name}: average score ${Math.round(rollup.avgScore)}, ${rollup.strong} strong, ${rollup.weak} weak out of ${rollup.count} metrics`}
              className={`flex flex-col items-center gap-2 rounded-xl border p-3 text-center transition-all ${
                active
                  ? "border-primary/60 bg-primary/[0.07]"
                  : "border-card-border bg-card-muted hover:border-primary/40"
              }`}
            >
              <HealthRing score={rollup.avgScore} size={54} />
              <div className="min-w-0">
                <div className="flex items-center justify-center gap-1 text-muted">
                  {catIcon(CATEGORY_ICON[cat.id] ?? "currency", "h-3 w-3")}
                  <span className="truncate text-body-sm font-semibold text-foreground">
                    {cat.name}
                  </span>
                </div>
                <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
                  <span className="text-success">{rollup.strong}↑</span> ·{" "}
                  <span className="text-error">{rollup.weak}↓</span> · {rollup.count} total
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default CategoryHealthOverview;
