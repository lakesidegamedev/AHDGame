"use client";

import dynamic from "next/dynamic";
import { memo, useState } from "react";
import { SectionLabel } from "@/components/ui/SectionLabel";
import { formatPct } from "../wikiElectionHelpers";
import type { PrimaryResult, PrimarySnapshotPoint } from "../wikiElectionTypes";

const PrimaryTrendChart = dynamic(
  () => import("./PrimaryTrendChart").then((m) => ({ default: m.PrimaryTrendChart })),
  { ssr: false }
);

interface PrimaryResultsSectionProps {
  primaryResults: PrimaryResult[];
  snapshotHistory?: PrimarySnapshotPoint[];
}

export const PrimaryResultsSection = memo(function PrimaryResultsSection({
  primaryResults,
  snapshotHistory,
}: PrimaryResultsSectionProps) {
  const [showTrend, setShowTrend] = useState(true);

  if (primaryResults.length === 0) return null;

  const hasTrend = snapshotHistory && snapshotHistory.length >= 2;

  return (
    <section className="mb-10 ">
      <div className="flex items-center justify-between mb-1">
        <SectionLabel as="h3">Primary results by party</SectionLabel>
        {hasTrend && (
          <button
            onClick={() => setShowTrend((v) => !v)}
            className="text-body-sm text-muted hover:text-foreground transition-colors"
          >
            {showTrend ? "Hide trend" : "Show trend"}
          </button>
        )}
      </div>
      <p className="mb-4 text-body text-muted">
        The primary phase determined each party&apos;s nominee through competitive intra-party
        contests. Results reflect weighted primary scores incorporating campaign performance
        metrics. The candidate with the highest score in each party secured that party&apos;s
        nomination for the general election.
      </p>
      <div className="space-y-6">
        {primaryResults.map((party) => (
          <div key={party.partyId} className="border-b border-card-border/60 py-2.5">
            <h3 className="mb-3 font-medium" style={{ color: party.partyColor }}>
              {party.partyName}
            </h3>

            {/* Trendline chart */}
            {hasTrend && showTrend && (
              <PrimaryTrendChart
                partyId={party.partyId}
                partyName={party.partyName}
                partyColor={party.partyColor}
                candidates={party.candidates}
                snapshotHistory={snapshotHistory!}
              />
            )}

            {/* Share bars */}
            <div className="mb-4 space-y-2">
              {party.candidates.map((candidate) => (
                <div key={`primary-bar-${party.partyId}-${candidate.characterName}`}>
                  <div className="mb-1 flex items-center justify-between gap-3 text-body-sm">
                    <span className="truncate font-medium text-foreground">
                      {candidate.characterName}
                    </span>
                    <span className="tabular-nums text-muted">{formatPct(candidate.sharePct)}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-card-elevated">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(candidate.sharePct, candidate.primaryScore > 0 ? 1 : 0)}%`,
                        backgroundColor: party.partyColor,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            {/* Detail table */}
            <div className="overflow-x-auto">
              <table className="w-full text-body">
                <thead>
                  <tr className="border-b border-card-border text-left">
                    <th className="border-b border-card-border py-1.5 pr-4 text-body-sm font-semibold uppercase tracking-[0.06em] text-muted">
                      Candidate
                    </th>
                    <th className="border-b border-card-border py-1.5 pr-4 text-body-sm font-semibold uppercase tracking-[0.06em] text-muted">
                      Primary score
                    </th>
                    <th className="border-b border-card-border py-1.5 pr-4 text-body-sm font-semibold uppercase tracking-[0.06em] text-muted">
                      Share
                    </th>
                    {party.candidates.some((c) => c.delegates != null) && (
                      <th className="border-b border-card-border py-1.5 pr-4 text-body-sm font-semibold uppercase tracking-[0.06em] text-muted">
                        Delegates
                      </th>
                    )}
                    <th className="border-b border-card-border py-1.5 text-body-sm font-semibold uppercase tracking-[0.06em] text-muted">
                      Result
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {party.candidates.map((c) => (
                    <tr
                      key={c.characterName}
                      className="border-b border-card-border/50 last:border-0 hover:bg-card-elevated/30 transition-colors"
                    >
                      <td className="border-b border-card-border/60 py-2 pr-4 font-medium text-foreground">
                        {c.characterName}
                      </td>
                      <td className="border-b border-card-border/60 py-2 pr-4 text-muted">
                        {c.primaryScore.toFixed(1)}
                      </td>
                      <td className="border-b border-card-border/60 py-2 pr-4 text-muted">
                        {formatPct(c.sharePct)}
                      </td>
                      {party.candidates.some((cand) => cand.delegates != null) && (
                        <td className="border-b border-card-border/60 py-2 pr-4 text-muted">
                          {c.delegates ?? 0}
                        </td>
                      )}
                      <td className="py-2">
                        {c.won ? (
                          <span className="rounded bg-success/10 border border-success/25 px-2 py-0.5 text-body-sm font-medium text-success">
                            Nominee
                          </span>
                        ) : (
                          <span className="text-muted">-</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
});
