"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { fetchJson } from "@/lib/observability/fetchJson";
import type {
  LongTermCrisesOverview,
  LongTermCrisisSummary,
} from "@/lib/crises/queries/loadLongTermCrises";

export default function LongTermCrisesStrip({
  initialCrises,
}: {
  initialCrises?: LongTermCrisisSummary[];
}) {
  const [crises, setCrises] = useState<LongTermCrisisSummary[]>(initialCrises ?? []);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (initialCrises) return;
    let active = true;
    fetchJson<LongTermCrisesOverview>("/api/world/crises/long-term", {
      feature: "long-term-crises-strip",
      cache: "no-store",
    })
      .then((data) => {
        if (active && data?.crises) {
          setCrises(data.crises);
          setLoadError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to load persistent global crises."
          );
        }
      });
    return () => {
      active = false;
    };
  }, [initialCrises]);

  if (loadError) {
    return (
      <section
        aria-label="Persistent global crises"
        className="rounded-xl border border-error/30 bg-error/10 p-3 text-body-sm text-error"
      >
        {loadError}
      </section>
    );
  }

  if (crises.length === 0) return null;

  return (
    <section
      aria-label="Persistent global crises"
      className="space-y-2 rounded-xl border border-card-border bg-card-muted/60 p-3 shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="text-body-sm font-semibold uppercase tracking-wide text-muted">
          Persistent global crises
        </div>
        <span className="text-body-sm text-muted">
          Long-term pressures requiring multilateral action
        </span>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {crises.map((c) => (
          <Link
            key={c.slug}
            href={`/world/crises/${c.slug}`}
            className="group flex flex-col justify-between rounded-lg border border-card-border bg-card p-3.5 transition-colors hover:border-primary/40 hover:bg-card-elevated/40"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-foreground group-hover:text-primary">
                  {c.shortTitle}
                </span>
                <Badge color={c.riskTone}>{c.statusLabel}</Badge>
              </div>
              <div className="mt-1.5 font-mono text-body-lg font-bold tabular-nums text-foreground">
                {c.headlineMetricValue}
              </div>
              <div className="text-body-sm text-muted">{c.headlineMetricLabel}</div>
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-card-border pt-2 text-body-sm text-muted">
              <span>{c.activeResolutions} active org policies</span>
              <span className="group-hover:text-primary">Open →</span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
