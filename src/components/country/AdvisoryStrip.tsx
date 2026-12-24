"use client";

import Link from "next/link";
import { useState } from "react";

export interface CountryAdvisoryItem {
  id: string;
  tag: string;
  tone: "warning" | "info" | "success" | "error";
  summary: string;
  detail?: string;
  actionLabel?: string;
  href?: string;
  onAction?: () => void;
}

const TONE_BADGE: Record<CountryAdvisoryItem["tone"], string> = {
  error: "bg-error/15 text-error",
  warning: "bg-warning/15 text-warning",
  success: "bg-success/15 text-success",
  info: "bg-info/15 text-info",
};

const TONE_PRIORITY: Record<CountryAdvisoryItem["tone"], number> = {
  error: 0,
  warning: 1,
  success: 2,
  info: 3,
};

/**
 * Compact, non-blocking strip surfacing accurate, data-driven live signals and
 * optional recommended links. Mirrors CorpNoticesPanel visually. Error items
 * always show; other items cap at `maxVisible` behind a toggle so pages stay
 * calm while preserving every cue.
 */
export function AdvisoryStrip({
  items,
  title = "Live signals",
  subtitle = "Optional based on your strategy",
  maxVisible = 2,
}: {
  items: CountryAdvisoryItem[];
  title?: string;
  subtitle?: string;
  maxVisible?: number;
}) {
  const [expanded, setExpanded] = useState(false);

  if (items.length === 0) return null;

  const sorted = [...items].sort((a, b) => TONE_PRIORITY[a.tone] - TONE_PRIORITY[b.tone]);
  const errorItems = sorted.filter((item) => item.tone === "error");
  const otherItems = sorted.filter((item) => item.tone !== "error");

  const visibleOthers = expanded
    ? otherItems
    : otherItems.slice(0, Math.max(0, maxVisible - errorItems.length));
  const visible = [...errorItems, ...visibleOthers];
  const hasHidden = sorted.length > visible.length || (expanded && sorted.length > maxVisible);

  return (
    <section
      aria-label={title}
      className="overflow-hidden rounded-xl border border-card-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border bg-card-elevated/40 px-3.5 py-2">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
            {title} ({items.length})
          </span>
          {subtitle && <span className="text-body-sm text-muted">{subtitle}</span>}
        </div>
        {hasHidden && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="rounded-md border border-card-border bg-card px-2.5 py-1 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
          >
            {expanded ? "Show fewer" : `Show all (${items.length})`}
          </button>
        )}
      </div>
      <ul className="divide-y divide-card-border/70">
        {visible.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-start gap-x-3 gap-y-1.5 px-3.5 py-2.5 text-body-sm sm:flex-nowrap sm:items-center"
          >
            <span
              className={`min-w-20 shrink-0 rounded-[4px] px-2 py-0.5 text-center text-body-sm font-bold uppercase tracking-[0.06em] ${TONE_BADGE[item.tone]}`}
            >
              {item.tag}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-foreground">{item.summary}</p>
              {item.detail && <p className="mt-0.5 text-body-sm text-muted">{item.detail}</p>}
            </div>
            {item.actionLabel && item.href ? (
              <Link
                href={item.href}
                className="shrink-0 whitespace-nowrap font-semibold text-primary underline-offset-4 hover:underline"
              >
                {item.actionLabel}
              </Link>
            ) : item.actionLabel && item.onAction ? (
              <button
                type="button"
                onClick={item.onAction}
                className="shrink-0 whitespace-nowrap font-semibold text-primary underline-offset-4 hover:underline"
              >
                {item.actionLabel}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
