"use client";

import dynamic from "next/dynamic";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import type { RegionalVote } from "@/lib/elections/rules/nationalVoteByRegion";
import { useRegionGeometry } from "@/lib/maps/useRegionGeometry";
import { formatPercent, formatPercentagePoints } from "@/lib/ui/numbers";
import { formatVotes } from "./ElectionDetailHelpers";

const RegionalGeoMap = dynamic(
  () => import("@/components/maps/RegionalGeoMap").then((m) => ({ default: m.RegionalGeoMap })),
  {
    ssr: false,
    loading: () => <div className="h-72 animate-pulse rounded-lg bg-card-border/50" />,
  }
);

interface RegionalVotePanelProps {
  regions: readonly RegionalVote[];
  candidates: readonly { id: string; name: string; color: string }[];
}

/** Map and table of where a nationwide presidential vote was cast. */
export function RegionalVotePanel({ regions, candidates }: RegionalVotePanelProps) {
  const t = useTranslations("elections.regionalVote");
  const codes = useMemo(() => regions.map((r) => r.id), [regions]);
  const { features } = useRegionGeometry(codes);

  const rows = useMemo(
    () =>
      regions
        .map((region) => {
          const total = Object.values(region.votesByCandidate).reduce((a, b) => a + b, 0);
          const ranked = candidates
            .map((c) => ({ ...c, votes: region.votesByCandidate[c.id] ?? 0 }))
            .sort((a, b) => b.votes - a.votes);
          return {
            ...region,
            total,
            ranked: ranked.map((c) => ({ ...c, pct: total > 0 ? (c.votes / total) * 100 : 0 })),
          };
        })
        .sort((a, b) => b.total - a.total),
    [regions, candidates]
  );
  const shown = useMemo(
    () => candidates.filter((c) => regions.some((r) => (r.votesByCandidate[c.id] ?? 0) > 0)),
    [candidates, regions]
  );
  if (rows.length < 2 || shown.length === 0) return null;

  const drawn = new Set((features ?? []).map((f) => String(f.properties?.regionCode ?? "")));
  const hasMap = codes.some((code) => drawn.has(code));

  return (
    <section className="rounded-xl border border-card-border bg-card overflow-hidden">
      <div className="border-b border-card-border bg-card-elevated px-4 py-3 sm:px-5">
        <h3 className="text-body-lg font-semibold">{t("title")}</h3>
        <p className="mt-1 text-body-sm text-muted">{t("note")}</p>
      </div>
      <div className={hasMap ? "grid gap-4 p-4 lg:grid-cols-2" : "p-4"}>
        {hasMap && (
          <div>
            <div className="mx-auto w-full max-w-[480px]" style={{ aspectRatio: "480/400" }}>
              <RegionalGeoMap
                features={features ?? []}
                regionCodes={codes}
                width={480}
                height={400}
                hideCrowdedLabels
                regionData={Object.fromEntries(
                  rows.map((row) => [
                    row.id,
                    {
                      color: row.ranked[0].color,
                      label: row.name,
                      tooltip: row.ranked
                        .filter((c) => c.votes > 0)
                        .slice(0, 4)
                        .map((c) => `${c.name}: ${formatPercent(c.pct)}`),
                    },
                  ])
                )}
              />
            </div>
            <div className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 text-body-sm text-muted">
              {shown.map((c) => (
                <span key={c.id} className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-3 w-3 rounded-sm"
                    style={{ backgroundColor: c.color }}
                  />
                  {c.name}
                </span>
              ))}
            </div>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-body">
            <thead>
              <tr className="border-b border-card-border text-left text-body-sm text-muted">
                <th className="py-2 pr-3 font-medium">{t("region")}</th>
                <th className="py-2 pr-3 font-medium">{t("leader")}</th>
                <th className="py-2 pr-3 text-right font-medium">{t("share")}</th>
                <th className="py-2 pr-3 text-right font-medium">{t("margin")}</th>
                <th className="py-2 text-right font-medium">{t("votes")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border">
              {rows.map((row) => {
                const [first, second] = row.ranked;
                return (
                  <tr key={row.id}>
                    <td className="py-2 pr-3 font-medium">{row.name}</td>
                    <td className="py-2 pr-3">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="inline-block h-3 w-3 shrink-0 rounded-sm"
                          style={{ backgroundColor: first.color }}
                        />
                        {first.name}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatPercent(first.pct)}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatPercentagePoints(first.pct - (second?.pct ?? 0))}
                    </td>
                    <td className="py-2 text-right tabular-nums text-muted">
                      {formatVotes(row.total)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
