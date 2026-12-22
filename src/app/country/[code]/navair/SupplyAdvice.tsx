"use client";

import { useState } from "react";
import type { SupplyAdvice as Advice } from "@/lib/navair/rules/supply";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import { toneText, type Tone } from "@/lib/ui/tone";

function supplyTone(supply: number): Tone {
  if (supply >= 70) return "gain";
  if (supply > 25) return "warning";
  return "loss";
}

export function SupplyAdvice({
  advice,
  options,
  naval,
}: {
  advice: Advice | undefined;
  options: Array<{ name: string; advice: Advice; allowed: boolean }>;
  naval: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  if (!advice) return null;
  const tone = supplyTone(advice.supply);
  const rating = advice.supply >= 70 ? "Good" : advice.supply > 25 ? "Limited" : "Critical";
  return (
    <div className="mt-3 rounded-lg border border-card-border bg-background/50 p-3 text-body-sm text-muted">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`font-medium ${toneText(tone)}`}>
          Next-turn supply estimate: {formatPercent(Math.round(advice.supply), 0)} ({rating})
        </p>
        <span className="text-body-sm text-muted">
          Base: <span className="text-foreground">{advice.base}</span> ({advice.access})
        </span>
      </div>
      {naval && (
        <p className="mt-1 text-body-sm tabular-nums text-muted">
          Your berth demand: {formatScore(advice.ownDemand, 1)} of {formatScore(advice.capacity, 1)}{" "}
          allocated (shared port load {formatScore(advice.demand, 1)} of{" "}
          {formatScore(advice.sharedCapacity, 1)})
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-3">
        <button
          type="button"
          className="text-body-sm font-medium text-primary hover:underline"
          onClick={() => setShowBreakdown(!showBreakdown)}
        >
          {showBreakdown ? "Hide supply details" : "Supply details"}
        </button>
        <button
          type="button"
          className="text-body-sm font-medium text-primary hover:underline"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Hide resupply locations" : "Compare resupply locations"}
        </button>
      </div>
      {showBreakdown && (
        <div className="mt-2 space-y-2 border-t border-card-border pt-2">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 tabular-nums sm:grid-cols-5">
            <div>
              <dt className="text-muted">Distance</dt>
              <dd className="text-foreground">-{formatScore(advice.distancePenalty, 0)}</dd>
            </div>
            <div>
              <dt className="text-muted">Terrain</dt>
              <dd className="text-foreground">-{formatScore(advice.terrainPenalty, 0)}</dd>
            </div>
            <div>
              <dt className="text-muted">Crowding</dt>
              <dd className="text-foreground">-{formatScore(advice.crowdingPenalty, 1)}</dd>
            </div>
            <div>
              <dt className="text-muted">Hostile coast</dt>
              <dd className="text-foreground">-{formatScore(advice.hostilePenalty, 0)}</dd>
            </div>
            <div>
              <dt className="text-muted">Airlift bonus</dt>
              <dd className={toneText(advice.airliftBonus > 0 ? "gain" : "neutral")}>
                +{formatScore(advice.airliftBonus, 0)}
              </dd>
            </div>
          </dl>
          <p className="text-body-sm text-muted">
            Berths are shared with other navies at the base. Aircraft do not use naval berths.
            Estimates use current deployments and agreements; supply is saved when the next turn
            runs.
          </p>
        </div>
      )}
      {expanded && (
        <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-card-border bg-card">
          <table className="w-full text-left text-body-sm">
            <thead className="border-b border-card-border bg-card-elevated text-muted">
              <tr>
                <th className="px-2.5 py-2 font-medium">Station</th>
                <th className="px-2.5 py-2 font-medium">Supply if moved here</th>
                <th className="px-2.5 py-2 font-medium">Support base / access</th>
                <th className="px-2.5 py-2 font-medium">
                  {naval ? "Shared berth load / capacity" : "Naval berths"}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border/60">
              {options.map(({ name, advice: a, allowed }) => (
                <tr key={name} className={!allowed ? "text-muted" : toneText(supplyTone(a.supply))}>
                  <td className="px-2.5 py-1.5 text-foreground">{name}</td>
                  <td className="px-2.5 py-1.5 tabular-nums">
                    {allowed ? formatPercent(Math.round(a.supply), 0) : "Inland: no naval station"}
                  </td>
                  <td className="px-2.5 py-1.5 text-muted">
                    {a.base} / {a.access}
                  </td>
                  <td className="px-2.5 py-1.5 tabular-nums text-muted">
                    {naval
                      ? `${formatScore(a.demand, 1)} / ${formatScore(a.sharedCapacity, 1)}`
                      : "Not required"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
