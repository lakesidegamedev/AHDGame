"use client";

import { CATEGORY_LABELS } from "../actionsConstants";

interface CategoryFilterProps {
  categories: string[];
  /** Card count per category id (plus "all"); renders as a trailing badge. */
  counts?: Record<string, number>;
  activeCategory: string;
  onCategoryChange: (cat: string) => void;
}

export default function CategoryFilter({
  categories,
  counts,
  activeCategory,
  onCategoryChange,
}: CategoryFilterProps) {
  return (
    <div
      role="tablist"
      aria-label="Filter operations by category"
      className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-hide"
    >
      {categories.map((cat) => {
        const active = activeCategory === cat;
        const count = counts?.[cat];
        return (
          <button
            key={cat}
            role="tab"
            aria-selected={active}
            onClick={() => onCategoryChange(cat)}
            className={`flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body font-medium transition-colors ${
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            {cat === "all" ? "All operations" : CATEGORY_LABELS[cat]}
            {count !== undefined && (
              <span className="text-body-sm tabular-nums text-muted">{count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
