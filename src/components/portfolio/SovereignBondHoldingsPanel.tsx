"use client";

import { useEffect, useState } from "react";
import { AnchorUnitNote } from "@/components/currency/AnchorUnit";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatCompactAmount, formatCount, formatScore } from "@/lib/ui/numbers";

interface CountryHolding {
  countryCode: string;
  faceValue: number;
  demandContribution: number;
}

interface SovereignHoldingsResponse {
  characterId: string;
  currentTurn: number;
  holdings: CountryHolding[];
}

interface Props {
  characterId: string;
}

type State =
  { kind: "loading" } | { kind: "ready"; data: SovereignHoldingsResponse } | { kind: "error" };

export function SovereignBondHoldingsPanel({ characterId }: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/character/${characterId}/sovereign-holdings`);
        if (!res.ok) {
          if (!cancelled) setState({ kind: "error" });
          return;
        }
        const data = (await res.json()) as SovereignHoldingsResponse;
        if (!cancelled) setState({ kind: "ready", data });
      } catch {
        if (!cancelled) setState({ kind: "error" });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [characterId]);

  if (state.kind === "loading") {
    return (
      <div className="rounded-xl border border-card-border bg-card p-5">
        <h3 className="text-body-lg font-semibold text-foreground">Sovereign bond holdings</h3>
        <div className="mt-2 min-h-[96px] space-y-2">
          <Skeleton className="h-3 w-3/4" />
          {[1, 2, 3].map((i) => (
            <div key={i} className="flex items-center justify-between gap-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-24" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="rounded-xl border border-card-border bg-card p-5">
        <h3 className="text-body-lg font-semibold text-foreground">Sovereign bond holdings</h3>
        <p className="mt-2 text-body text-muted">Holdings unavailable</p>
      </div>
    );
  }

  const { holdings } = state.data;

  if (holdings.length === 0) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-5">
        <h3 className="text-body-lg font-semibold text-foreground">Sovereign bond holdings</h3>
        <p className="mt-2 text-body text-muted">No sovereign holdings</p>
      </div>
    );
  }

  const formatFace = (v: number) =>
    v >= 1_000_000 ? `₳${formatCompactAmount(v)}` : `₳${formatCount(v)}`;

  const maxContribution = Math.max(
    ...holdings.map((h) => Math.max(0, h.demandContribution)),
    0.0001
  );

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">Sovereign bond holdings</h3>
          <p className="mt-1 text-body-sm text-muted">
            Your contribution to each country&apos;s bond market demand signal.
          </p>
        </div>
        <span className="rounded-md border border-card-border bg-card-elevated px-2.5 py-0.5 text-body-sm font-medium tabular-nums text-muted">
          {holdings.length} {holdings.length === 1 ? "issuer" : "issuers"}
        </span>
      </div>
      <AnchorUnitNote className="mt-1.5" />
      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-body-sm">
          <thead className="border-b border-card-border text-left text-muted">
            <tr>
              <th className="py-2 font-medium">Country</th>
              <th className="py-2 text-right font-medium">Face value</th>
              <th className="py-2 text-right font-medium">Demand contribution</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-card-border/60">
            {holdings.map((h) => {
              const barPct = Math.min(
                100,
                Math.round((Math.max(0, h.demandContribution) / maxContribution) * 100)
              );
              return (
                <tr key={h.countryCode} className="transition-colors hover:bg-card-elevated/40">
                  <td className="py-2.5 font-semibold text-foreground">{h.countryCode}</td>
                  <td className="py-2.5 text-right font-medium tabular-nums text-foreground">
                    {formatFace(h.faceValue)}
                  </td>
                  <td className="py-2.5 text-right tabular-nums">
                    <div className="inline-flex items-center justify-end gap-2">
                      <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-track sm:inline-block">
                        <span
                          className="block h-full rounded-full bg-success"
                          style={{ width: `${barPct}%` }}
                        />
                      </span>
                      <span className="font-semibold text-success">
                        +{formatScore(h.demandContribution, 4)}
                      </span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
