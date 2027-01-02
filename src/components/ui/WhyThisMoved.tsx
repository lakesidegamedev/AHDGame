"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp } from "lucide-react";

export interface DeltaReason {
  label: string;
  /** Signed impact on the headline figure (for example +4.2 or -1.5). */
  delta: number;
  /** Optional short explanation of why this factor moved. */
  detail?: string;
  href?: string;
}

export interface WhyThisMovedProps {
  title: string;
  summary?: string;
  totalDelta?: number;
  unit?: string;
  reasons: readonly DeltaReason[];
  /** Number of reasons shown by default so screens stay simple and readable. */
  defaultVisible?: number;
  /** Formats a signed value; replaces the default number plus `unit`. */
  format?: (value: number) => string;
}

function formatSigned(value: number, unit: string): string {
  const rounded = Math.round(value * 10) / 10;
  const prefix = rounded > 0 ? "+" : "";
  return `${prefix}${rounded}${unit}`;
}

/**
 * Reusable plain-English delta breakdown ("Why this moved") for War,
 * Sovereignty, Budget/Wages, and Legislation/Nominations.
 */
export function WhyThisMoved({
  title,
  summary,
  totalDelta,
  unit = "",
  reasons,
  defaultVisible = 3,
  format = (value) => formatSigned(value, unit),
}: WhyThisMovedProps) {
  const [expanded, setExpanded] = useState(false);
  const sorted = [...reasons].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const visible = expanded ? sorted : sorted.slice(0, defaultVisible);
  const hasMore = sorted.length > defaultVisible;

  return (
    <section className="rounded-xl border border-card-border bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-body-lg font-semibold text-foreground">{title}</h3>
          {summary && <p className="mt-0.5 text-body-sm text-muted">{summary}</p>}
        </div>
        {totalDelta !== undefined && (
          <span
            className={`shrink-0 rounded-full border px-2.5 py-0.5 font-mono text-body-sm font-semibold tabular-nums ${
              totalDelta > 0
                ? "border-success/40 bg-success/10 text-success"
                : totalDelta < 0
                  ? "border-danger/40 bg-danger/10 text-danger"
                  : "border-card-border bg-card-muted text-muted"
            }`}
          >
            {format(totalDelta)}
          </span>
        )}
      </div>

      {visible.length > 0 && (
        <ul className="space-y-2">
          {visible.map((reason) => (
            <li
              key={reason.label}
              className="flex items-start justify-between gap-3 rounded-lg border border-card-border/60 bg-background/50 px-3 py-2"
            >
              <div className="min-w-0">
                <div className="text-body-sm font-medium text-foreground">
                  {reason.href ? (
                    <Link href={reason.href} className="hover:text-primary hover:underline">
                      {reason.label}
                    </Link>
                  ) : (
                    reason.label
                  )}
                </div>
                {reason.detail && <p className="text-caption text-muted">{reason.detail}</p>}
              </div>
              <span
                className={`shrink-0 font-mono text-body-sm font-semibold tabular-nums ${
                  reason.delta > 0
                    ? "text-success"
                    : reason.delta < 0
                      ? "text-danger"
                      : "text-muted"
                }`}
              >
                {format(reason.delta)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {hasMore && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 text-body-sm font-medium text-primary hover:underline"
        >
          {expanded ? (
            <>
              Show fewer factors <ChevronUp className="h-4 w-4" aria-hidden />
            </>
          ) : (
            <>
              Show all {sorted.length} factors <ChevronDown className="h-4 w-4" aria-hidden />
            </>
          )}
        </button>
      )}
    </section>
  );
}
