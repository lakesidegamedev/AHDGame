"use client";

import { useState } from "react";
import { formatCount } from "@/lib/ui/numbers";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useRouter } from "next/navigation";
import { CrisisV2Strip } from "@/components/crises/CrisisV2Strip";
import type { CrisisV2Detail as Detail, CrisisV2ScarView } from "@/lib/crises/queries/crisisV2View";
import { noResponseText, threatLevelLabel } from "@/components/crises/crisisV2Format";
import { STAGE_LABEL, type LedgerRowView } from "@/lib/crises/v2/ledgerView";

const SCAR_LABEL: Record<CrisisV2ScarView["kind"], string> = {
  regionalOutput: "Regional output recovering",
  plantCapacity: "Industrial capacity recovering",
  institutionalTrust: "Public trust rebuilding",
  population: "Population shock recovering",
  creditStanding: "Credit standing recovering",
};

export function ledgerSentence(row: LedgerRowView): string {
  if (row.action) {
    return `${row.holderName} (${row.roleLabel}) moved on "${row.action}"`;
  }
  return `${row.holderName} (${row.roleLabel}) held back while pressure was ${threatLevelLabel(row.severity).toLowerCase()}`;
}

export function WhoDidWhat({ rows }: { rows: LedgerRowView[] }) {
  const [showAi, setShowAi] = useState(false);
  if (rows.length === 0) return null;

  const primaryRows = rows.filter(
    (r) => !r.isNpp && (r.action !== null || r.role === "headOfState")
  );
  const aiOrIdleCount = rows.length - primaryRows.length;
  const shownRows = showAi || primaryRows.length === 0 ? rows : primaryRows;

  return (
    <section className="rounded-xl border border-card-border bg-card shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border px-5 py-3">
        <div>
          <h2 className="text-body font-semibold text-foreground">
            Developments &amp; leader moves
          </h2>
          <p className="mt-0.5 text-body-sm text-muted">
            Latest actions taken as the crisis unfolded.
          </p>
        </div>
        {aiOrIdleCount > 0 && primaryRows.length > 0 && (
          <button
            type="button"
            onClick={() => setShowAi((prev) => !prev)}
            className="text-body-sm font-medium text-primary hover:underline"
          >
            {showAi ? "Hide routine & AI logs" : `Show ${aiOrIdleCount} more`}
          </button>
        )}
      </div>
      <ul className="divide-y divide-card-border/60 text-body">
        {shownRows.map((row, i) => (
          <li
            key={`${row.turn}-${row.role}-${i}`}
            className="flex flex-wrap items-baseline gap-x-3 px-5 py-2.5"
          >
            <span className="w-16 shrink-0 text-body-sm tabular-nums text-muted">
              Turn {row.turn}
            </span>
            <span className="min-w-0 flex-1">
              <span className={row.action ? "font-medium text-foreground" : "text-muted"}>
                {ledgerSentence(row)}
              </span>{" "}
              <span className="text-body-sm text-muted">· {STAGE_LABEL[row.stage]}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ScarList({ scars }: { scars: CrisisV2ScarView[] }) {
  if (scars.length === 0) return null;
  return (
    <section className="rounded-xl border border-card-border bg-card shadow-card">
      <div className="border-b border-card-border px-5 py-3">
        <h2 className="text-body font-semibold text-foreground">Long-term recovery</h2>
        <p className="mt-0.5 text-body-sm text-muted">
          Knock-on damage that fades gradually over time.
        </p>
      </div>
      <ul className="divide-y divide-card-border/60 text-body">
        {scars.map((scar, i) => (
          <li key={`${scar.kind}-${scar.target}-${i}`} className="px-5 py-2.5">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="text-foreground">
                {SCAR_LABEL[scar.kind]} in {scar.target}
              </span>
              <span className="text-body-sm text-muted">
                {scar.turnsToHeal > 0 ? `${scar.turnsToHeal} turns to recover` : "Recovered"}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-card-elevated">
              <div
                className="h-full bg-success"
                style={{ width: `${Math.round(scar.healed * 100)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Crisis v2 block for the detail page: stage, threat pulse, moves, developments and recovery. */
export default function CrisisV2Detail({
  crisisId,
  detail,
  hasDecision,
}: {
  crisisId: string;
  detail: Detail;
  hasDecision?: boolean;
}) {
  const router = useRouter();
  const ended = detail.stage === "resolved";
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-card-border bg-card p-4 shadow-card">
        <h2 className="mb-2 text-body font-semibold text-foreground">
          {ended ? "How it ended" : "Take action & live situation"}
        </h2>
        <CrisisV2Strip crisisId={crisisId} v2={detail} onPulled={() => router.refresh()} />
        {!ended && !hasDecision && detail.levers.length === 0 && (
          <p className="mt-2 text-body-sm text-muted">
            {noResponseText(detail.responders, detail.decisionClosed)}
          </p>
        )}
      </section>
      {!!detail.spending?.length && (
        <section className="rounded-xl border border-card-border bg-card p-4 shadow-card">
          <h2 className="text-body font-semibold text-foreground">Treasury commitments</h2>
          <p className="mt-1 text-body-sm text-muted">
            Funds pledged by each country in its own currency.
          </p>
          <ul className="mt-2 space-y-2 text-body">
            {detail.spending.map(({ countryId, amounts, total }) => (
              <li key={countryId}>
                <p className="font-medium text-foreground">
                  {getCountryDisplayName(countryId as CountryId)} · {formatCount(total)} total
                </p>
                <p className="text-body-sm text-muted">
                  {amounts.map((amount) => formatCount(amount)).join(" + ")}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <WhoDidWhat rows={detail.ledger} />
      <ScarList scars={detail.scars} />
    </div>
  );
}
