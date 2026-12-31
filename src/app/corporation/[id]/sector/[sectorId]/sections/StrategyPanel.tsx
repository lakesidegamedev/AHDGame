"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { formatUnitsPer100, strategyUnitMix } from "@/lib/corporations/rules/strategyUnitMix";
import { InfoTooltip } from "@/components/InfoTooltip";
import StrategyChangeConfirm from "@/components/corporation/StrategyChangeConfirm";
import {
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_SUFFIX,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { SECTOR_STRATEGIES, STRATEGY_TRANSITION_TURNS } from "@/lib/constants/sectorStrategies";
import { isExtractionStrategyZeroYield } from "@/lib/corporations/extractionStrategyAvailability";
import PeriodToggle from "../components/PeriodToggle";
import type {
  StrategyData,
  SectorData,
  CorporationRef,
  AvailableStrategy,
  Financials,
  Margins,
} from "../types";

/** Formats a per-100-unit commodity mix entry list sorted largest first. */
function formatMixEntries(rates: Partial<Record<CommodityType, number>>): string | null {
  const entries = Object.entries(rates)
    .filter(([, rate]) => (rate ?? 0) > 0)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  if (entries.length === 0) return null;
  return entries
    .map(
      ([commodity, rate]) =>
        `${COMMODITY_LABELS[commodity as CommodityType] ?? commodity} ${formatUnitsPer100(rate ?? 0)}`
    )
    .join(", ");
}

/** Compact per-100-unit input/output line matching Market & Supply and the confirm dialog. */
function StrategyMixSummary({
  sectorType,
  strategyId,
  preset,
  strategyRecipe,
}: {
  sectorType: string;
  strategyId: string;
  preset: string;
  strategyRecipe: NonNullable<ReturnType<typeof useWorldFlags>["strategyRecipe"]>;
}) {
  const mix = strategyUnitMix(sectorType, strategyId, preset, strategyRecipe);
  const outputs = formatMixEntries(mix.outputs);
  const inputs = formatMixEntries(mix.inputs);
  if (!outputs && !inputs) return null;
  const basisLabel =
    sectorType === "retail"
      ? "Units per 100 handled (before site upgrades and shortages)"
      : "Units per 100 output (before site upgrades and shortages)";
  return (
    <span className="block text-body-sm tabular-nums text-muted" title={basisLabel}>
      {outputs && (
        <>
          <span className="font-medium text-foreground/80">Makes:</span> {outputs}
        </>
      )}
      {outputs && inputs && " · "}
      {inputs && (
        <>
          <span className="font-medium text-foreground/80">Needs:</span> {inputs}
        </>
      )}
    </span>
  );
}

/** Whole-unit capacity count for the retool preview. */
function formatUnitCount(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);
}

interface StrategyPanelProps {
  strategy: StrategyData;
  sector: SectorData;
  corporation: CorporationRef;
  isCeo: boolean;
  strategyUpdating: boolean;
  cancelTransitionLoading: boolean;
  onStrategyChange: (strategyId: string) => void;
  onCancelTransition: () => void;
  stateResources?: Partial<Record<string, number>> | null;
  /** Current financials/margins: baseline every projection is diffed from. */
  financials?: Financials | null;
  margins?: Margins | null;
  /** Installed capacity in units/day for the capacity re-denomination readout. */
  plantsCapacityUnits?: number | null;
  /** The strategy the retool hint points at, marked in the picker. */
  suggestedStrategyId?: string | null;
  /** Target selected by the shortage hint, reviewed through the existing confirmation. */
  initialReviewStrategyId?: string | null;
  onReviewComplete?: () => void;
}

/** Short player copy for why a production method cannot be picked. */
function lockReasonLabel(reason: string | null | undefined, opensYear?: number | null): string {
  if (reason === "research") return "Awaiting research breakthrough";
  if (reason === "prerequisite") return "Waiting on research in other sectors";
  if (reason === "sunset") return "Retired, closed to new sites";
  if (reason === "diffusion") {
    return opensYear != null ? `Reaches this country in ${opensYear}` : "Not yet in this country";
  }
  return reason ?? "Locked";
}

/**
 * Combines a candidate strategy's margin and revenue legs into projected
 * margin and daily operating profit delta for legacy (non-funded) worlds.
 */
export function projectStrategyOutcome(
  s: AvailableStrategy,
  currentRealizedRevenue: number | null,
  currentEffectiveMargin: number | null
): { projectedMargin: number; profitDelta: number } | null {
  if (
    currentRealizedRevenue == null ||
    currentEffectiveMargin == null ||
    s.projectedMarginDelta == null
  ) {
    return null;
  }
  const projectedMargin = currentEffectiveMargin + s.projectedMarginDelta;
  const projectedRevenue = currentRealizedRevenue * (1 + (s.projectedRealizationDelta ?? 0));
  const currentProfit = (currentRealizedRevenue * currentEffectiveMargin) / 100;
  const projectedProfit = (projectedRevenue * projectedMargin) / 100;
  return { projectedMargin, profitDelta: projectedProfit - currentProfit };
}

function DeltaCell({
  value,
  format,
  title,
  signed = false,
}: {
  value: number | null | undefined;
  format: (v: number) => string;
  title?: string;
  /** When true, format receives |v| and DeltaCell prefixes "+" or "-" explicitly. */
  signed?: boolean;
}) {
  if (value == null) return <span className="text-muted/50">n/a</span>;
  const flat = Math.abs(value) < 0.05;
  const prefix = value > 0 ? "+" : signed ? "-" : "";
  return (
    <span
      className={`tabular-nums ${flat ? "text-muted" : value > 0 ? "text-success" : "text-error"}`}
      title={title}
    >
      {flat ? "0" : `${prefix}${format(signed ? Math.abs(value) : value)}`}
    </span>
  );
}

export default function StrategyPanel({
  strategy,
  sector,
  corporation,
  isCeo,
  strategyUpdating,
  cancelTransitionLoading,
  onStrategyChange,
  onCancelTransition,
  stateResources,
  financials,
  margins,
  plantsCapacityUnits,
  suggestedStrategyId = null,
  initialReviewStrategyId = null,
  onReviewComplete,
}: StrategyPanelProps) {
  const { formatAmount } = useCurrency();
  const { preset, strategyRecipe } = useWorldFlags();
  const liquidCode = corporation.liquidCurrencyCode as
    import("@/lib/constants/currencies").CurrencyCode | undefined;
  const [period, setPeriod] = useState<MoneyPeriod>("turn");
  const [showLocked, setShowLocked] = useState(false);
  const [pendingStrategyId, setPendingStrategyId] = useState<string | null>(() => {
    const target = strategy.availableStrategies.find(
      (option) => option.id === initialReviewStrategyId
    );
    if (
      !isCeo ||
      strategy.isTransitioning ||
      strategy.cooldownRemaining > 0 ||
      !target ||
      target.locked ||
      target.id === strategy.currentStrategyId ||
      (sector.sectorType === "extraction" &&
        isExtractionStrategyZeroYield(
          SECTOR_STRATEGIES.extraction.find((candidate) => candidate.id === target.id) ?? {
            supply: {},
          },
          stateResources
        ))
    )
      return null;
    return target.id;
  });
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  const periodFactorFromDaily = MONEY_PERIOD_FACTOR[period];
  const periodFactorFromTurn = periodFactorFromDaily * TURNS_PER_DAY;
  const suffix = MONEY_PERIOD_SUFFIX[period];

  const fromStrategyName =
    strategy.availableStrategies.find((s) => s.id === strategy.transitionFromStrategyId)?.name ??
    "Previous";

  const pct =
    strategy.transitionProgress != null ? Math.round(strategy.transitionProgress * 100) : 0;

  const isZeroYield = (s: AvailableStrategy) =>
    sector.sectorType === "extraction" &&
    isExtractionStrategyZeroYield(
      (SECTOR_STRATEGIES["extraction"] ?? []).find((candidate) => candidate.id === s.id) ?? {
        supply: {},
      },
      stateResources
    );

  const unlockedStrategies = strategy.availableStrategies.filter(
    (s) => !s.locked || s.id === strategy.currentStrategyId
  );
  const lockedStrategies = strategy.availableStrategies.filter(
    (s) => !!s.locked && s.id !== strategy.currentStrategyId
  );

  const currentStrategy = strategy.availableStrategies.find(
    (s) => s.id === strategy.currentStrategyId
  );
  const currentRevDaily = financials?.realizedRevenue ?? financials?.revenue ?? null;
  const currentEffectiveMargin = margins?.effective ?? null;

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-6">
      {/* Header with compact timescale toggle */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-heading font-bold text-foreground">Operating strategy</h2>
            <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-body-sm font-semibold text-primary">
              {strategy.currentStrategyName}
            </span>
            <InfoTooltip
              width={290}
              trigger={
                <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                  ?
                </span>
              }
            >
              <p className="text-body-sm text-muted">
                Changes commodity inputs and outputs. Switching costs{" "}
                {formatAmount(strategy.retoolCost, liquidCode)} and takes{" "}
                {STRATEGY_TRANSITION_TURNS} turns ({strategy.transitionMarginPenalty.toFixed(1)}%
                margin penalty during transition).
                {plantsCapacityUnits != null && plantsCapacityUnits > 0
                  ? ` Your ${formatUnitCount(plantsCapacityUnits)} capacity units are re-denominated into the new mix at equal value.`
                  : ""}
              </p>
            </InfoTooltip>
          </div>
          <p className="text-body-sm text-muted">
            Switch cost: {formatAmount(strategy.retoolCost, liquidCode)} ·{" "}
            {STRATEGY_TRANSITION_TURNS}-turn retool
            {strategy.availableStrategies.some((s) => (s.retoolCostMultiplier ?? 1) < 1)
              ? " · Retired-method discount available"
              : ""}
            {strategy.cooldownRemaining > 0 && !strategy.isTransitioning
              ? ` · Cooldown: ${strategy.cooldownRemaining} turns`
              : ""}
          </p>
        </div>

        <PeriodToggle period={period} onChange={setPeriod} />
      </div>

      {/* Transition status badges & bar */}
      {strategy.isTransitioning && (
        <div className="space-y-2 rounded-lg border border-card-border bg-background/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!strategy.isReversing ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2.5 py-0.5 text-body-sm font-medium text-warning">
                {fromStrategyName} → {strategy.currentStrategyName} ({pct}%)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-error/30 bg-error/10 px-2.5 py-0.5 text-body-sm font-medium text-error">
                Reversing → {strategy.currentStrategyName} ({pct}%)
              </span>
            )}
            <span className="text-body-sm text-warning">
              -{Math.abs(strategy.transitionMarginPenalty).toFixed(1)}% margin penalty during
              transition
            </span>
          </div>
          {strategy.transitionProgress != null && (
            <div className="h-2 overflow-hidden rounded-full bg-card-elevated">
              <div
                className={`h-full rounded-full transition-all ${strategy.isReversing ? "bg-error" : "bg-primary"}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}

          {isCeo && !strategy.isReversing && (
            <div className="pt-1">
              {!showCancelConfirm ? (
                <button
                  type="button"
                  onClick={() => setShowCancelConfirm(true)}
                  disabled={cancelTransitionLoading}
                  className="rounded-lg border border-error/30 bg-error/10 px-3 py-1.5 text-body-sm font-medium text-error transition-colors hover:bg-error/20 disabled:opacity-50"
                >
                  Cancel transition ({formatAmount(strategy.cancelCost, liquidCode)})
                </button>
              ) : (
                <div className="space-y-2 rounded-lg border border-error/30 bg-error/10 p-3">
                  <p className="text-body-sm font-medium text-error">Cancel this transition?</p>
                  <p className="text-body-sm text-muted">
                    Cost: {formatAmount(strategy.cancelCost, liquidCode)} · Reversal: ~
                    {strategy.reversalTurns} turns · Cannot cancel again once reversing.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowCancelConfirm(false);
                        onCancelTransition();
                      }}
                      disabled={cancelTransitionLoading}
                      className="rounded-lg bg-error px-3 py-1.5 text-body-sm font-semibold text-white transition-colors hover:bg-error/80 disabled:opacity-50"
                    >
                      {cancelTransitionLoading ? "Cancelling..." : "Confirm cancel"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCancelConfirm(false)}
                      disabled={cancelTransitionLoading}
                      className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium text-muted transition-colors hover:text-foreground disabled:opacity-50"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Strategy comparison table (CEO only, no active transition or cooldown) */}
      {isCeo && !strategy.isTransitioning && strategy.cooldownRemaining <= 0 && (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-lg border border-card-border">
            <table className="w-full min-w-[460px] border-collapse text-body-sm">
              <thead>
                <tr className="border-b border-card-border bg-background/60 text-body-sm font-semibold uppercase tracking-wider text-muted">
                  <th className="px-3.5 py-2 text-left">Strategy</th>
                  <th
                    className="px-2.5 py-2 text-right"
                    title="Estimated operating margin at live commodity prices"
                  >
                    Est. margin
                  </th>
                  <th
                    className="px-2.5 py-2 text-right"
                    title="Estimated revenue at live commodity prices"
                  >
                    Est. revenue
                  </th>
                  <th
                    className="px-3.5 py-2 text-right"
                    title="Signed change in operating profit compared to your current strategy"
                  >
                    Net profit {suffix}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border/50">
                {unlockedStrategies.map((s) => {
                  const isCurrent = s.id === strategy.currentStrategyId;
                  const isPending = s.id === pendingStrategyId;
                  const zeroYield = isZeroYield(s);
                  const unavailable = zeroYield || !!s.locked;

                  const hasFunded = s.projectedNetProfitDeltaPerTurn != null;
                  const legacyOutcome =
                    !isCurrent && !hasFunded
                      ? projectStrategyOutcome(s, currentRevDaily, currentEffectiveMargin)
                      : null;

                  const marginPct = isCurrent
                    ? (s.projectedMarginPct ?? currentEffectiveMargin)
                    : (s.projectedMarginPct ?? legacyOutcome?.projectedMargin ?? null);
                  const estRevDisplay =
                    s.projectedRevenuePerTurn != null
                      ? s.projectedRevenuePerTurn * periodFactorFromTurn
                      : isCurrent && currentRevDaily != null
                        ? currentRevDaily * periodFactorFromDaily
                        : currentRevDaily != null && s.projectedRealizationDelta != null
                          ? currentRevDaily *
                            (1 + s.projectedRealizationDelta) *
                            periodFactorFromDaily
                          : null;
                  const netProfitDelta = isCurrent
                    ? null
                    : hasFunded
                      ? s.projectedNetProfitDeltaPerTurn! * periodFactorFromTurn
                      : legacyOutcome != null
                        ? legacyOutcome.profitDelta * periodFactorFromDaily
                        : null;

                  return (
                    <tr
                      key={s.id}
                      onClick={() => {
                        if (strategyUpdating || unavailable || isCurrent) return;
                        setPendingStrategyId(isPending ? null : s.id);
                      }}
                      onKeyDown={(e) => {
                        if (strategyUpdating || unavailable || isCurrent) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setPendingStrategyId(isPending ? null : s.id);
                        }
                      }}
                      tabIndex={strategyUpdating || unavailable || isCurrent ? -1 : 0}
                      role="button"
                      aria-disabled={strategyUpdating || unavailable || isCurrent}
                      aria-label={`Select ${s.name} strategy`}
                      aria-pressed={isPending}
                      className={`transition-colors ${
                        isCurrent
                          ? "bg-primary/10"
                          : unavailable
                            ? "opacity-45"
                            : isPending
                              ? "cursor-pointer bg-primary/5"
                              : "cursor-pointer hover:bg-card-elevated/50"
                      }`}
                    >
                      <td className="px-3.5 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-foreground">{s.name}</span>
                          {isCurrent && (
                            <span className="rounded bg-primary/15 px-1.5 py-0.5 text-body-sm font-semibold text-primary">
                              Active
                            </span>
                          )}
                          {s.id === suggestedStrategyId && !isCurrent && !unavailable && (
                            <span className="rounded bg-info/15 px-1.5 py-0.5 text-body-sm font-semibold text-info">
                              Buyers waiting
                            </span>
                          )}
                        </div>
                        <span className="block text-body-sm text-muted">
                          {zeroYield
                            ? "No deposits in this state"
                            : s.locked
                              ? lockReasonLabel(s.lockReason, s.lockOpensYear)
                              : s.description}
                        </span>
                        {!unavailable && strategyRecipe && (
                          <StrategyMixSummary
                            sectorType={sector.sectorType}
                            strategyId={s.id}
                            preset={preset}
                            strategyRecipe={strategyRecipe}
                          />
                        )}
                        {!isCurrent &&
                          !unavailable &&
                          s.retoolCost != null &&
                          (s.retoolCostMultiplier ?? 1) < 1 && (
                            <span className="block text-body-sm font-medium text-success">
                              Switch costs {formatAmount(s.retoolCost, liquidCode)}: retired method
                              discount
                            </span>
                          )}
                        {plantsCapacityUnits != null &&
                          plantsCapacityUnits > 0 &&
                          !isCurrent &&
                          !unavailable &&
                          s.capacityAfterRetool != null && (
                            <span className="block text-body-sm tabular-nums text-info">
                              {formatUnitCount(s.capacityAfterRetool)} units/day after retool
                            </span>
                          )}
                      </td>

                      <td className="px-2.5 py-2.5 text-right tabular-nums">
                        {unavailable ? (
                          <span className="text-muted/50">n/a</span>
                        ) : isCurrent ? (
                          <span className="font-semibold text-foreground">
                            {marginPct != null ? `${marginPct.toFixed(1)}%` : "n/a"}
                          </span>
                        ) : (
                          <div className="space-y-0.5">
                            {marginPct != null && (
                              <span className="block font-semibold text-foreground">
                                {marginPct.toFixed(1)}%
                              </span>
                            )}
                            <span className="block text-body-sm">
                              <DeltaCell
                                value={s.projectedMarginDelta}
                                format={(v) => `${v.toFixed(1)}pp`}
                              />
                            </span>
                          </div>
                        )}
                      </td>

                      <td className="px-2.5 py-2.5 text-right tabular-nums">
                        {unavailable ? (
                          <span className="text-muted/50">n/a</span>
                        ) : (
                          <div className="space-y-0.5">
                            {estRevDisplay != null && (
                              <span className="block font-semibold text-foreground">
                                {formatAmount(estRevDisplay, liquidCode)}
                              </span>
                            )}
                            {!isCurrent && s.projectedRealizationDelta != null && (
                              <span className="block text-body-sm">
                                <DeltaCell
                                  value={s.projectedRealizationDelta * 100}
                                  format={(v) => `${v.toFixed(1)}%`}
                                />
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-3.5 py-2.5 text-right font-semibold tabular-nums">
                        {isCurrent ? (
                          <span className="text-body-sm font-normal text-muted">Current</span>
                        ) : unavailable || netProfitDelta == null ? (
                          <span className="text-muted/50">n/a</span>
                        ) : (
                          <DeltaCell
                            value={netProfitDelta}
                            signed
                            format={(absVal) => formatAmount(absVal, liquidCode)}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Collapsible locked strategies */}
          {lockedStrategies.length > 0 && (
            <div className="text-body-sm">
              <button
                type="button"
                onClick={() => setShowLocked((v) => !v)}
                aria-expanded={showLocked}
                className="inline-flex items-center gap-1 font-medium text-muted transition-colors hover:text-foreground"
              >
                <ChevronRight
                  className={`h-3.5 w-3.5 transition-transform ${showLocked ? "rotate-90" : ""}`}
                  aria-hidden
                />
                {showLocked ? "Hide" : "Show"} {lockedStrategies.length} locked{" "}
                {lockedStrategies.length === 1 ? "strategy" : "strategies"}
              </button>
              {showLocked && (
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {lockedStrategies.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-lg border border-card-border bg-background/40 px-3 py-2 opacity-75"
                    >
                      <p className="font-semibold text-foreground">{s.name}</p>
                      <p className="text-body-sm text-muted">
                        {lockReasonLabel(s.lockReason, s.lockOpensYear)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {pendingStrategyId && sector && (
            <StrategyChangeConfirm
              sectorType={sector.sectorType}
              mediaOperatingModelsEnabled={strategy.mediaOperatingModelsEnabled === true}
              currentStrategyId={strategy.currentStrategyId}
              targetStrategyId={pendingStrategyId}
              quoteUrl={`/api/corporations/${encodeURIComponent(String(corporation.sequentialId ?? corporation._id))}/sectors/${encodeURIComponent(sector._id)}`}
              liquidCurrencyCode={corporation.liquidCurrencyCode}
              loading={strategyUpdating}
              onConfirm={() => {
                onStrategyChange(pendingStrategyId);
                setPendingStrategyId(null);
                onReviewComplete?.();
              }}
              onCancel={() => {
                setPendingStrategyId(null);
                onReviewComplete?.();
              }}
            />
          )}

          <p className="text-body-sm text-muted">
            Estimates use live commodity prices and assume current market share. Select a strategy
            row to review the exact retool quote before confirming.
          </p>
        </div>
      )}

      {/* Read-only strategy display for non-CEOs */}
      {!isCeo && currentStrategy && (
        <div className="rounded-lg border border-card-border bg-background/40 p-3.5 text-body-sm">
          <p className="font-semibold text-foreground">{currentStrategy.name}</p>
          <p className="mt-0.5 text-muted">{currentStrategy.description}</p>
          {strategyRecipe && (
            <div className="mt-1">
              <StrategyMixSummary
                sectorType={sector.sectorType}
                strategyId={currentStrategy.id}
                preset={preset}
                strategyRecipe={strategyRecipe}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
