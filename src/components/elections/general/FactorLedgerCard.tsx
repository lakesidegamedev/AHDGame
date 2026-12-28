"use client";

/**
 * Factor Ledger card: read-only breakdown of why a presidential candidate is
 * ahead or behind, split into named factors.
 *
 * Renders the candidate's national waterfall from `ElectionResponse.factorLedger`
 * (computed server-side, never recomputed). Each factor is a signed diverging
 * bar: positive toward the candidate (party color), negative away (drag red).
 *
 * Fog-of-war: the waterfall is public for every candidate, but `bucketAppeal`
 * is present only for a candidate the viewer owns. Renders nothing when the
 * field is absent.
 */

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { WhyThisMoved } from "@/components/ui/WhyThisMoved";
import { bucketLabel } from "@/lib/demographics/bucketLabels";
import type {
  FactorLedgerSnapshot,
  CandidateNationalLedger,
  FactorContribution,
} from "@/lib/elections/engine/factorLedger";

export interface FactorLedgerCandidate {
  id: string;
  name: string;
  color: string;
}

const DRAG_COLOR = "#ef4444";

function signedInt(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${rounded.toLocaleString()}`;
}

function CandidateSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: FactorLedgerCandidate[];
  onChange: (id: string) => void;
}) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-body-sm font-medium text-muted">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded border border-card-border bg-background px-2 py-1 text-body-sm"
      >
        {options.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function FactorRow({
  factor: f,
  maxAbs,
  positiveColor,
}: {
  factor: FactorContribution;
  maxAbs: number;
  positiveColor: string;
}) {
  const t = useTranslations("elections");
  const isPositive = f.voteDelta >= 0;
  const widthPct = maxAbs > 0 ? (Math.abs(f.voteDelta) / maxAbs) * 50 : 0;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-baseline justify-between text-body-sm">
        <span className="font-semibold">
          {f.label}
          {typeof f.multiplier === "number" ? (
            <span className="ml-1 tabular-nums font-normal text-muted">
              x{f.multiplier.toFixed(2)}
            </span>
          ) : null}
        </span>
        <span
          className="tabular-nums font-bold"
          style={{ color: isPositive ? positiveColor : DRAG_COLOR }}
        >
          {signedInt(f.voteDelta)} {t("factorLedger.votesUnit")}
        </span>
      </div>
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-background">
        <span
          className="absolute top-0 h-full"
          style={{ left: "50%", width: 1, background: "var(--card-border)" }}
        />
        <span
          className="absolute top-0 h-full"
          style={{
            left: isPositive ? "50%" : `${50 - widthPct}%`,
            width: `${widthPct}%`,
            background: isPositive ? positiveColor : DRAG_COLOR,
            opacity: 0.85,
          }}
        />
      </div>
    </div>
  );
}

export function FactorLedgerCard({
  data,
  candidates,
  countryId,
}: {
  data?: FactorLedgerSnapshot | null;
  candidates: FactorLedgerCandidate[];
  /**
   * Whose electorate this is, so the bucket names come out in the country's own
   * language where a table exists for it.
   */
  countryId?: string;
}) {
  const t = useTranslations("elections");
  const national: CandidateNationalLedger[] = useMemo(
    () => data?.byCandidateNational ?? [],
    [data]
  );

  // Default focus: the leader (byCandidateNational is finalVotes-sorted).
  const defaultId = national[0]?.candidateId ?? null;
  const [focusId, setFocusId] = useState<string | null>(defaultId);

  const focus =
    national.find((c) => c.candidateId === focusId) ??
    national.find((c) => c.candidateId === defaultId) ??
    null;

  const candidateById = useMemo(() => {
    const m = new Map<string, FactorLedgerCandidate>();
    for (const c of candidates) m.set(c.id, c);
    return m;
  }, [candidates]);

  // Only offer candidates that actually carry a ledger row.
  const selectable = useMemo(
    () =>
      national
        .map((n) => candidateById.get(n.candidateId))
        .filter((c): c is FactorLedgerCandidate => c != null),
    [national, candidateById]
  );

  if (!data || national.length === 0) return null;

  const move = data.shareMoves?.find((row) => row.candidateId === focus?.candidateId);
  const focusDisplay = focus ? candidateById.get(focus.candidateId) : undefined;
  const positiveColor = focusDisplay?.color ?? "#22c55e";
  const focusName = focusDisplay?.name ?? t("factorLedger.candidateFallback");

  const maxAbs = focus ? Math.max(0, ...focus.factors.map((f) => Math.abs(f.voteDelta))) : 0;
  const bucketAppeal = focus?.bucketAppeal ?? [];

  return (
    <div className="rounded-xl border border-card-border bg-card p-4 shadow-sm">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-body-lg font-semibold text-muted">{t("factorLedger.title")}</h3>
        <span className="text-body-sm font-medium text-muted">
          {t("factorLedger.recordedTurn", { turn: data.recordedTurn })}
        </span>
      </div>
      <p className="mb-3 text-body-sm leading-snug text-muted">{t("factorLedger.subtitle")}</p>

      {selectable.length > 0 && focus ? (
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <CandidateSelect
            label={t("factorLedger.candidateLabel")}
            value={focus.candidateId}
            options={selectable}
            onChange={setFocusId}
          />
        </div>
      ) : null}

      {focus ? (
        <>
          <div className="mb-2 flex items-baseline justify-between text-body-sm">
            <span className="font-semibold" style={{ color: positiveColor }}>
              {focusName}
            </span>
            <span className="tabular-nums text-muted">
              {t("factorLedger.baseline")}: {Math.round(focus.nominalWeight).toLocaleString()}
            </span>
          </div>
          {move && move.reasons.length > 0 && (
            <div className="mb-3">
              <WhyThisMoved
                title={t("factorLedger.movedTitle")}
                summary={t("factorLedger.movedSummary")}
                totalDelta={move.total}
                reasons={move.reasons.map((reason) => ({ ...reason, detail: "" }))}
              />
            </div>
          )}
          <div className="flex flex-col gap-2">
            {focus.factors.map((f) => (
              <FactorRow key={f.key} factor={f} maxAbs={maxAbs} positiveColor={positiveColor} />
            ))}
          </div>
          <div className="mt-3 flex items-baseline justify-between border-t border-card-border pt-2 text-body-sm">
            <span className="font-semibold uppercase tracking-wider text-muted">
              {t("factorLedger.totalVotes")}
            </span>
            <span className="tabular-nums font-bold" style={{ color: positiveColor }}>
              {Math.round(focus.finalVotes).toLocaleString()} {t("factorLedger.votesUnit")}
            </span>
          </div>

          {bucketAppeal.length > 0 ? (
            <div className="mt-3 flex flex-col gap-1.5">
              <div className="text-body-sm font-medium text-muted">
                {t("factorLedger.bucketsTitle")}
              </div>
              {/* The engine's bucket ids are internal — `education:no_college`,
                  `wealth:middle`. Printing them raw asked the reader to learn
                  the model's field names to find out who is behind them. */}
              {bucketAppeal.map((b) => (
                <div key={b.bucket} className="flex items-baseline justify-between text-body-sm">
                  <span className="font-semibold">{bucketLabel(b.bucket, countryId)}</span>
                  <span className="tabular-nums text-muted">
                    {(b.appealShare * 100).toFixed(1)}%
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
