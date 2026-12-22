"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { BUSTING_COOLDOWN_TURNS, unionBustingCashCost } from "@/lib/labour/unionBusting";
import { buildPeopleWagePreview, buildUnionStatusSummary } from "@/lib/labour/rules/peoplePreview";
import type { Margins, SectorData } from "../types";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent, formatScore } from "@/lib/ui/numbers";

interface UnionBustingPanelProps {
  sector: SectorData;
  isCeo: boolean;
  corpId: string;
  sectorId: string;
  /** Called after a busting attempt resolves to refresh sector state. */
  onBusted: () => void;
  /** Optional labour cost per turn (same currency as display) to quote standing premium in cash. */
  labourCostPerTurn?: number | null;
  /** Optional display formatter matching WageLevelPanel's currency unit. */
  formatCost?: (perTurnAmount: number) => string;
  /** Optional corp liquid currency code for formatting up-front busting cash cost. */
  liquidCurrencyCode?: string;
  /** Optional margins for computing the unionization drift target pin. */
  margins?: Margins | null;
  /** Optional embedded Union Leader organize/raid deck rendered inside the same card. */
  children?: ReactNode;
}

/**
 * Unified Union status & actions card: shared status badge, representing-union
 * pill, visual unionization gauge with drift target + 55% strike threshold,
 * CEO Union-busting deck (odds bar, outcomes, formatted cash cost), and
 * embedded slot for the Union Leader organize/raid deck.
 */
export default function UnionBustingPanel({
  sector,
  isCeo,
  corpId,
  sectorId,
  onBusted,
  labourCostPerTurn = null,
  formatCost,
  liquidCurrencyCode,
  margins,
  children,
}: UnionBustingPanelProps) {
  const { formatAmount, toInternalFrom } = useCurrency();
  const liquidCode = (liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const [busting, setBusting] = useState(false);
  const [message, setMessage] = useState("");
  const [succeeded, setSucceeded] = useState<boolean | null>(null);

  const unionization = sector.unionization ?? 0;
  const inCooldown = sector.bustingCooldownUntilTurn != null && sector.bustingCooldownUntilTurn > 0;

  const status = buildUnionStatusSummary({
    unionization,
    unionLawBias: sector.unionLawBias ?? null,
    labourCostPerTurn,
  });

  const driftPreview = buildPeopleWagePreview({
    activeWageLevel: sector.wageLevel ?? 1,
    draftWageLevel: sector.wageLevel ?? 1,
    labourCostPerTurn: null,
    sectorProfitPerTurn: null,
    costOfLivingIndex: margins?.costOfLiving ?? null,
    unemploymentRate: margins?.unemploymentRate ?? null,
    minWageKaitzRatio: sector.minWageKaitzRatio ?? null,
    unionLawBias: sector.unionLawBias ?? null,
    representingUnionApproval: sector.representingUnionApproval ?? null,
    workerExpectationIndex: sector.workerExpectationIndex ?? null,
  });

  const rawCost = sector.bustingCost ?? unionBustingCashCost(sector.revenue ?? 0);
  const formattedBustCost = formatAmount(
    liquidCode ? toInternalFrom(rawCost, liquidCode) : rawCost,
    liquidCode
  );
  const fmtTurnCash = (val: number | null) =>
    val != null && formatCost ? `${formatCost(val)}/turn` : null;

  const peaceStatus = sector.strikeActive
    ? { label: "Strike active", cls: "border-card-border bg-card-muted/60 text-error" }
    : unionization >= status.strikeThreshold
      ? { label: "Strike risk", cls: "border-card-border bg-card-muted/60 text-warning" }
      : unionization >= 35
        ? { label: "Watch closely", cls: "border-card-border bg-card-muted/60 text-warning" }
        : { label: "Calm", cls: "border-card-border bg-card-muted/60 text-muted" };

  async function handleBust() {
    setBusting(true);
    setMessage("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/union-busting`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.ok) {
        setSucceeded(!!data.bustingSucceeded);
        setMessage(
          data.bustingSucceeded
            ? `It worked. Unionization fell to ${data.unionization.toFixed(1)}%.`
            : `It backfired. Unionization climbed to ${data.unionization.toFixed(1)}%.`
        );
        onBusted();
      } else {
        setSucceeded(false);
        setMessage(apiErrorText(data, "Failed to attempt union-busting"));
      }
    } catch {
      setSucceeded(false);
      setMessage("Network error");
    } finally {
      setBusting(false);
    }
  }

  const standingCash = fmtTurnCash(status.standingPremiumCostPerTurn);
  const winSavingsCash = fmtTurnCash(status.bustSuccessSavingsPerTurn);
  const backfireExtraCash = fmtTurnCash(status.bustBackfireExtraCostPerTurn);

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-6">
      {/* Shared header: single status pill + representing union badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-heading font-bold text-foreground">Union status &amp; actions</h2>
          <span
            className={`rounded-full border px-2.5 py-0.5 text-body-sm font-semibold ${peaceStatus.cls}`}
          >
            {peaceStatus.label}
          </span>
          <InfoTooltip
            width={280}
            trigger={
              <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                ?
              </span>
            }
          >
            <p className="text-body-sm text-muted">
              Strikes trigger when unionization exceeds {Math.round(status.strikeThreshold)}% and
              real wages lag worker expectations. Higher unionization also adds a standing wage
              premium.
            </p>
          </InfoTooltip>
        </div>

        {sector.representingUnionId && sector.representingUnionName ? (
          <Link
            href={`/unions/${sector.representingUnionId}`}
            className="rounded-full border border-primary/35 bg-primary/10 px-3 py-0.5 text-body-sm font-semibold text-primary hover:underline"
          >
            {sector.representingUnionName}
          </Link>
        ) : (
          <span className="rounded-full border border-card-border bg-background px-3 py-0.5 text-body-sm font-medium text-muted">
            Unrepresented shop
          </span>
        )}
      </div>

      {/* Shared visual unionization gauge */}
      <div className="space-y-3 rounded-lg border border-card-border bg-background/50 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-heading font-bold tabular-nums text-foreground">
              {formatPercent(unionization, 1)}
            </span>
            <span className="text-body-sm text-muted">organized</span>
            <span className="rounded border border-card-border bg-card px-2 py-0.5 text-body-sm font-medium tabular-nums text-muted">
              Target {formatPercent(driftPreview.currentUnionTarget, 1)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-body-sm tabular-nums text-muted">
            <span>
              Standing wage premium:{" "}
              <strong className="text-warning">
                +{formatPercent(status.standingPremiumPct, 1)}
              </strong>
              {standingCash ? ` (${standingCash})` : ""}
            </span>
            <span>
              Strike trigger:{" "}
              <strong className="text-error">&gt;{Math.round(status.strikeThreshold)}%</strong> +
              wage gap
            </span>
          </div>
        </div>

        <div className="space-y-1">
          <div
            className="relative h-2.5 w-full rounded-full bg-track"
            role="img"
            aria-label={`Unionization at ${formatScore(unionization, 1)} percent, strike threshold at ${Math.round(status.strikeThreshold)} percent`}
          >
            <div
              className={`h-full rounded-full transition-[width] ${
                unionization >= status.strikeThreshold ? "bg-error" : "bg-primary"
              }`}
              style={{ width: `${Math.max(1, Math.min(100, unionization))}%` }}
            />
            <div
              className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-1 rounded bg-foreground/80"
              style={{ left: `${Math.min(99, Math.max(0, driftPreview.currentUnionTarget))}%` }}
              title={`Drift target: ${formatPercent(driftPreview.currentUnionTarget, 1)}`}
            />
            <div
              className="pointer-events-none absolute -top-1 -bottom-1 w-0.5 bg-error"
              style={{ left: `${Math.min(99, Math.max(1, status.strikeThreshold))}%` }}
              title={`Strike threshold: ${Math.round(status.strikeThreshold)}%`}
            />
          </div>
          <div className="flex justify-between text-body-sm tabular-nums text-muted">
            <span>0%</span>
            <span className="text-error">
              {Math.round(status.strikeThreshold)}% Strike threshold
            </span>
            <span>100%</span>
          </div>
        </div>

        {sector.strikeActive && (
          <p className="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-body-sm font-medium text-error">
            Sector is currently striking: output and revenue are cut until wages close the gap or
            the strike expires.
          </p>
        )}
      </div>

      {/* CEO Action Deck: Union-busting */}
      {isCeo && (
        <div
          className="space-y-3.5 rounded-lg border border-card-border bg-background/50 p-4"
          data-testid="union-busting-deck"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-body-lg font-bold text-foreground">Union-busting</h3>
              <span className="rounded border border-card-border bg-card px-2 py-0.5 text-body-sm font-medium text-muted">
                CEO action
              </span>
            </div>
            {inCooldown ? (
              <span
                className="rounded-md bg-warning/15 px-2 py-0.5 text-body-sm font-medium text-warning"
                title="You recently attempted a bust here. You must wait until this turn before trying again."
              >
                On cooldown until turn {sector.bustingCooldownUntilTurn}
              </span>
            ) : (
              <span className="text-body-sm text-muted">
                Ready · {BUSTING_COOLDOWN_TURNS}-turn cooldown after use
              </span>
            )}
          </div>

          {/* Split odds bar */}
          <div className="space-y-1.5 text-body-sm">
            <div className="flex items-center justify-between font-semibold tabular-nums">
              <span className="text-success">{Math.round(status.bustSuccessChance)}% Success</span>
              <span className="text-error">{Math.round(status.bustBackfireChance)}% Backfire</span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-track">
              <div
                className="h-full bg-success"
                style={{ width: `${status.bustSuccessChance}%` }}
              />
              <div className="h-full bg-error" style={{ width: `${status.bustBackfireChance}%` }} />
            </div>
          </div>

          {/* 2-column outcome comparison */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-body-sm">
            <div className="space-y-1 rounded-lg border border-card-border border-l-2 border-l-success/60 bg-card p-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">If it succeeds</span>
                <span className="font-bold tabular-nums text-success">
                  -{formatPercent(status.bustSuccessDrop)}
                </span>
              </div>
              <p className="font-bold tabular-nums text-foreground">
                Unionization: {formatPercent(unionization, 1)} →{" "}
                {formatPercent(status.bustSuccessUnionization, 1)}
              </p>
              <p className="text-muted">
                {winSavingsCash
                  ? `Cuts standing union wage premium by ${winSavingsCash} and ends any active strike.`
                  : "Lowers standing union wage premium and ends any active strike."}
              </p>
            </div>

            <div className="space-y-1 rounded-lg border border-card-border border-l-2 border-l-error/60 bg-card p-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">If it backfires</span>
                <span className="font-bold tabular-nums text-error">
                  +{formatPercent(status.bustBackfireSpike)}
                </span>
              </div>
              <p className="font-bold tabular-nums text-foreground">
                Unionization: {formatPercent(unionization, 1)} →{" "}
                {formatPercent(status.bustBackfireUnionization, 1)}
              </p>
              <p className="text-muted">
                {backfireExtraCash
                  ? `Raises standing union wage premium by +${backfireExtraCash}; active strikes continue.`
                  : "Raises standing union wage premium; active strikes continue."}
              </p>
            </div>
          </div>

          {/* Formatted cash cost + action button */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-card-border pt-3">
            <div className="tabular-nums">
              <span className="block text-body-sm text-muted">
                Up-front cash cost (50% of daily scale)
              </span>
              <span className="text-body font-bold text-foreground" data-testid="bust-cost-value">
                {formattedBustCost}
              </span>
            </div>
            <button
              type="button"
              onClick={handleBust}
              disabled={busting || inCooldown}
              className="rounded-lg border border-error/40 bg-error/15 px-4 py-2 text-body-sm font-semibold text-error transition-colors hover:bg-error/25 disabled:opacity-50"
            >
              {busting ? "Attempting..." : "Bust the Union"}
            </button>
          </div>

          {message && (
            <p className={`text-body-sm font-medium ${succeeded ? "text-success" : "text-error"}`}>
              {message}
            </p>
          )}
        </div>
      )}

      {/* Embedded Union Leader deck (when provided) */}
      {children}
    </div>
  );
}
