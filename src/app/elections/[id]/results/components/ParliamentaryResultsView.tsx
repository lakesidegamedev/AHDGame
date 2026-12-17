"use client";

import { useMemo } from "react";
import type { ElectionResultsResponse } from "@/lib/elections/liveResults/types";
import { seatAllocationGap } from "@/lib/elections/liveResults/computeResults";
import { MajorityBar } from "./MajorityBar";
import { CandidateTotalsPanel } from "./CandidateTotalsPanel";
import { ResultsTable } from "./ResultsTable";
import { SeatProjectionBanner } from "./SeatProjectionBanner";

/**
 * Multi-seat layout for the Commons, Shūgiin, Bundestag, US House, and other chambers.
 * When sibling regions exist, the national board takes the stage: Westminster
 * seat bar with the majority line, the projection call, and regions declaring
 * one by one through the final hour.
 */
export function ParliamentaryResultsView({ data }: { data: ElectionResultsResponse }) {
  const { election, candidates, units, national } = data;
  const candidatesById = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);
  const isLive =
    election.status === "active" ||
    (national !== null && national.regionsDeclared < national.totalRegions);
  const parties = national?.parties.filter((party) => party.projectedSeats > 0) ?? [];
  const vacantSeats = national?.seatBalance?.vacantSeats ?? 0;
  const seatBalance =
    (!data.simulated && national?.seatBalance) ||
    seatAllocationGap(
      (national?.totalSeats ?? 0) - vacantSeats,
      parties.reduce((sum, party) => sum + party.projectedSeats, 0)
    );
  const nationalSegments = parties.map((party) => ({
    id: party.party,
    label: party.abbreviation,
    color: party.color,
    value: party.declaredSeats,
    softValue: Math.max(0, party.projectedSeats - party.declaredSeats),
  }));
  const seatRows = [
    { label: "Vacant holdover seats", seats: vacantSeats },
    { label: "Unallocated seats", seats: seatBalance.unallocatedSeats },
    { label: "Seat discrepancy", seats: seatBalance.discrepancy },
  ].filter((row) => row.seats !== 0);

  return (
    <div className="space-y-4">
      {national && <SeatProjectionBanner national={national} isLive={isLive} />}

      {national && (national.totalSeats > 0 || seatBalance.discrepancy !== 0) && (
        <div className="rounded-xl border border-card-border bg-card p-5">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="text-body-lg font-semibold">{national.chamberLabel} national picture</h3>
            <span className="text-body-sm text-muted tabular-nums">
              {national.totalSeats} seats · {national.majorityThreshold} for a majority
              {seatBalance.discrepancy === 0 && isLive && " · solid = declared, faded = projected"}
            </span>
          </div>
          {seatBalance.discrepancy === 0 && (
            <MajorityBar
              segments={nationalSegments}
              total={national.totalSeats}
              threshold={national.majorityThreshold}
              thresholdLabel={`${national.majorityThreshold}`}
            />
          )}
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            {parties.map((p) => (
              <span
                key={p.party}
                className="inline-flex items-center gap-1.5 text-body-sm tabular-nums"
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
                <span className="font-medium">{p.name}</span>
                <span className="text-muted">
                  {isLive ? `${p.declaredSeats} / ${p.projectedSeats} proj.` : p.projectedSeats}
                </span>
              </span>
            ))}
            {seatRows.map(({ label, seats }) => (
              <span
                key={label}
                className="inline-flex items-center gap-1.5 text-body-sm tabular-nums"
              >
                <span className="font-medium">{label}</span>
                <span className="text-muted">{seats}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {national && isLive && (
        <div className="rounded-xl border border-card-border bg-card p-5">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h3 className="text-body-lg font-semibold">Regions declaring</h3>
            <span className="text-body-sm text-muted tabular-nums">
              {national.regionsDeclared} of {national.totalRegions} declared
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {national.regions.map((r) => {
              const topParty = Object.entries(r.seatsByParty).sort((a, b) => b[1] - a[1])[0];
              const color = national.parties.find((p) => p.party === topParty?.[0])?.color;
              return (
                <span
                  key={r.electionId}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-body-sm transition-all duration-500 ${
                    r.declared
                      ? "border-card-border bg-card-border/40 font-medium"
                      : "border-card-border/50 text-muted opacity-60"
                  }`}
                  title={
                    r.declared && topParty
                      ? `${r.name}: ${topParty[1]} of ${r.seats} seats lead`
                      : r.name
                  }
                >
                  {r.declared && (
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: color ?? "var(--muted)" }}
                    />
                  )}
                  {r.name}
                  <span className="text-body-sm text-muted tabular-nums">{r.seats}</span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      <CandidateTotalsPanel candidates={candidates} mode="seats" />

      <ResultsTable
        units={units}
        candidatesById={candidatesById}
        unitLabel="Region"
        title={national ? "This region" : "Region result"}
      />
    </div>
  );
}
