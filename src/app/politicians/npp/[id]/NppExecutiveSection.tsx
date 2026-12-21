"use client";

import { useState } from "react";
import Link from "next/link";
import { Delta } from "@/components/ui/Figure";
import { SectionHeader } from "@/app/profile/components/ProfileMeters";
import { PROFILE_LINK_CLASS } from "@/app/profile/components/profileStyles";
import { formatCount } from "@/lib/ui/numbers";

export interface ExecutiveTrackRow {
  lane: string;
  laneLabel: string;
  level: number;
  turns: number;
  relMarginPp: number;
  kpisMet: number;
  kpisMissed: number;
  isActive: boolean;
}

export interface ExecutiveSummaryProps {
  ceoStyleLabel: string | null;
  primaryCeoLevel: number;
  profitShareCapPct: number;
  nextGateSummary: string;
  overheadDiscountDisplay: string;
  pricingSpeedPct: number;
  logisticsLabel: string;
  cadenceLabel: string;
  ledCorporation: {
    name: string;
    sequentialId?: number;
    tenureStartTurn?: number;
    tenureTiming?: string | null;
    ceoSalaryDisplay: string;
    alignment: number;
    alignmentBand: string;
    compensationTier: string;
    governanceGrade: string;
  } | null;
  trackRows: ExecutiveTrackRow[];
}

export function NppExecutiveSection({
  ceoStyleLabel,
  primaryCeoLevel,
  profitShareCapPct,
  nextGateSummary,
  overheadDiscountDisplay,
  pricingSpeedPct,
  logisticsLabel,
  cadenceLabel,
  ledCorporation,
  trackRows,
}: ExecutiveSummaryProps) {
  const [showBonuses, setShowBonuses] = useState(false);

  return (
    <section>
      <SectionHeader
        action={
          <button
            type="button"
            aria-expanded={showBonuses}
            onClick={() => setShowBonuses((prev) => !prev)}
            className={`text-body-sm ${PROFILE_LINK_CLASS}`}
          >
            {showBonuses ? "Hide executive details" : "Executive tier & bonuses"}
          </button>
        }
      >
        Executive career
      </SectionHeader>

      <div className="space-y-4">
        {ledCorporation ? (
          <div className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-body-sm text-muted">Chief executive</p>
                <Link
                  href={`/corporation/${ledCorporation.sequentialId ?? ""}`}
                  className={`text-body-lg font-semibold ${PROFILE_LINK_CLASS}`}
                >
                  {ledCorporation.name}
                </Link>
                {ledCorporation.tenureTiming && (
                  <p className="mt-0.5 text-body-sm text-muted">{ledCorporation.tenureTiming}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-body-sm">
                <span className="rounded-full border border-card-border bg-card-elevated px-2.5 py-0.5 font-medium text-gold">
                  Tier {formatCount(primaryCeoLevel)}
                </span>
                {ceoStyleLabel && (
                  <span className="rounded-full border border-card-border px-2.5 py-0.5 text-muted">
                    {ceoStyleLabel}
                  </span>
                )}
              </div>
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 border-t border-card-border/60 pt-3 text-body-sm sm:grid-cols-4">
              <div>
                <dt className="text-muted">Board alignment</dt>
                <dd className="font-medium capitalize text-foreground tabular-nums">
                  {ledCorporation.alignmentBand} ({formatCount(ledCorporation.alignment)}/100)
                </dd>
              </div>
              <div>
                <dt className="text-muted">Daily pay</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {ledCorporation.ceoSalaryDisplay}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Pay tier</dt>
                <dd className="font-medium capitalize text-foreground">
                  {ledCorporation.compensationTier}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Governance</dt>
                <dd className="font-medium text-foreground">
                  Grade {ledCorporation.governanceGrade}
                </dd>
              </div>
            </dl>
          </div>
        ) : (
          <p className="text-body-sm text-muted">
            Executive Tier {formatCount(primaryCeoLevel)}
            {ceoStyleLabel ? ` · ${ceoStyleLabel} style` : ""} · Available for subsidiary CEO
            appointment.
          </p>
        )}

        {showBonuses && (
          <div className="rounded-xl border border-card-border bg-card p-4 text-body-sm space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold text-foreground">
                Tier {formatCount(primaryCeoLevel)} operating profile
              </span>
              <span className="text-muted">
                Profit share cap: {formatCount(profitShareCapPct)}%
              </span>
            </div>
            <p className="text-muted">{nextGateSummary}</p>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 border-t border-card-border/60 pt-2 sm:grid-cols-4">
              <div>
                <dt className="text-muted">Overhead reduction</dt>
                <dd className="font-mono text-foreground tabular-nums">
                  {overheadDiscountDisplay}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Pricing pace</dt>
                <dd className="font-mono text-foreground tabular-nums">
                  {formatCount(pricingSpeedPct)}%
                </dd>
              </div>
              <div>
                <dt className="text-muted">Logistics</dt>
                <dd className="font-mono text-foreground">{logisticsLabel}</dd>
              </div>
              <div>
                <dt className="text-muted">Strategy cadence</dt>
                <dd className="font-mono text-foreground">{cadenceLabel}</dd>
              </div>
            </dl>
          </div>
        )}

        {trackRows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-body-sm">
              <thead>
                <tr className="border-b border-card-border text-left text-muted">
                  <th scope="col" className="pb-2 pr-3 font-medium">
                    Industry
                  </th>
                  <th scope="col" className="px-3 pb-2 text-right font-medium">
                    Tier
                  </th>
                  <th scope="col" className="px-3 pb-2 text-right font-medium">
                    Tenure
                  </th>
                  <th scope="col" className="px-3 pb-2 text-right font-medium">
                    Vs peers
                  </th>
                  <th scope="col" className="pb-2 pl-3 text-right font-medium">
                    Mandate goals
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border/60">
                {trackRows.map((row) => (
                  <tr key={row.lane}>
                    <td className="py-2.5 pr-3 capitalize text-foreground">
                      {row.laneLabel}
                      {row.isActive && <span className="ml-2 text-muted">(active)</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-gold">
                      Tier {formatCount(row.level)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-muted">
                      {formatCount(row.turns)} turns
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      <Delta value={row.relMarginPp} kind="points" digits={1} />
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-muted">
                      {formatCount(row.kpisMet)} met · {formatCount(row.kpisMissed)} missed
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
