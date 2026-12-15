"use client";

import {
  dominanceMultiplierForOrder,
  worstTollRatioForOrder,
} from "@/lib/corporations/rules/commodityDominanceRamp";
import { useTranslations } from "next-intl";
import InvestmentForecast from "./InvestmentForecast";
import {
  buildReturnSummary,
  forecastBlocker,
  hasBuildPrice,
  investmentForecastInput,
} from "../lib/investment";
import {
  OPERATING_RESERVE_TURNS,
  runAfterBuild,
  runAfterBuildMessage,
} from "@/lib/corporations/rules/operatingReserve";
import { plannedArrivalTurns } from "@/lib/corporations/buildDelivery";
import { pacedBuildTurns } from "@/lib/corporations/rules/capexPacing";
import { recommendSectorExpansion } from "@/lib/corporations/investment/expansion/rules";
import ConstructionFinanceControls from "./ConstructionFinanceControls";
import BuildMarketReadout from "@/components/corporation/BuildMarketReadout";
import { limitingBuildOutput } from "@/lib/corporations/rules/buildDemandCapacity";
import { COMMODITY_LABELS } from "@/lib/constants/commoditiesCore";
import type {
  ConstructionFinanceChoice,
  ConstructionFinanceRequest,
} from "@/lib/banking/rules/constructionRequest";
import { useMemo, useState } from "react";
import { Modal, Button } from "@/components/ui";
import { useCurrency } from "@/contexts/CurrencyContext";
import { AlertTriangle, ChevronDown, Info } from "lucide-react";
import type { PlantsData, StrategyData } from "../types";
import { fmtUnits, fmtMult, fmtPct } from "../lib/plants";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import {
  capitalizeFacility,
  facilityPlural,
  facilitySingular,
  facilityVocabulary,
} from "@/lib/constants/facilityVocabulary";
import { plantSizeForSector, plantsFromUnitsForSector } from "@/lib/constants/facilityQuantum";
import { MAX_BUILD_UNITS_PER_ORDER } from "@/lib/constants/capacityEconomy";
import type { StateLabourPoolView } from "@/lib/labour/rules/stateLabourPool";
import { poolOversubscribed } from "./StateLabourPool";
import { freightLoadStatus } from "@/lib/logistics/freightVisibility";
import {
  isSourcingFreightState,
  type SectorFreightState,
} from "@/lib/logistics/rules/stateFreightView";

import StrategySiteBuildDialog, { type StrategySiteActions } from "./StrategySiteBuildDialog";

interface BuildCapacityDialogProps {
  open: boolean;
  onClose: () => void;
  plants: PlantsData;
  /** The state's shared labour pool, for the unfilled-jobs warning. */
  stateLabourMarket?: StateLabourPoolView | null;
  stateName?: string;
  /** The target state's freight conditions, for the out-of-state shipping warning on sourcing worlds. */
  freightState?: SectorFreightState | null;
  /** Drives the facility noun throughout the dialog. */
  sectorType: OperatingSectorType;
  sectorLabel: string;
  strategy?: Pick<
    StrategyData,
    "currentStrategyId" | "currentStrategyName" | "availableStrategies"
  > | null;
  strategySiteActions?: StrategySiteActions;
  submitting: boolean;
  /** Server-side error text from the last attempt, or empty. */
  errorMessage: string;
  onWithdrawFinancing?: (claimId: string) => void;
  onSubmit: (units: number, financing?: ConstructionFinanceRequest) => void;
  /** Set when the last build was refused for the operating reserve: confirms it past the reserve. */
  onOverrideReserve?: () => void;
  reserveOverrideUnits?: number;
}

/** Nobody builds this many at once; the cap only stops a stray paste locking the dialog. */
const MAX_FACILITIES = 1_000_000;

/**
 * Desktop accelerators for the +/- buttons and the arrow keys. Holding a
 * modifier multiplies whatever step the control already walks, so shift on the
 * +10 button moves 100 and ctrl moves 1000. Touch users get the same reach from
 * the +10/-10 buttons and from typing the number straight in.
 */
function stepMultiplier(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): number {
  const coarse = e.ctrlKey || e.metaKey;
  if (coarse && e.shiftKey) return 1000;
  if (coarse) return 100;
  if (e.shiftKey) return 10;
  return 1;
}

function clampCount(n: number, maxFacilities: number): number {
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(maxFacilities, Math.floor(n));
}

/**
 * The build dialog: the one place a player turns money into productive capacity.
 *
 * Quantity, capacity and demand come first. The build total and payment choice
 * stay visible without opening the price calculation. The action footer stays
 * outside the scrolling content, including on small screens.
 *
 * Cost is exactly linear in units, so the whole preview is computed on the
 * client from the per-unit quote the page payload already carries. No round
 * trip per keystroke, and it is the same `computeBuildCost` the server charges.
 */
export default function BuildCapacityDialog({
  open,
  onClose,
  plants,
  stateLabourMarket,
  stateName,
  freightState,
  sectorType,
  sectorLabel,
  strategy,
  strategySiteActions,
  submitting,
  errorMessage,
  onSubmit,
  onOverrideReserve,
  reserveOverrideUnits,
  onWithdrawFinancing,
}: BuildCapacityDialogProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const { formatAmount, formatFull } = useCurrency();
  const workersDesired = plants.workersDesired ?? plants.workers;
  const labourStaffingFactor =
    plants.labourStaffingFactor ??
    (workersDesired > 0 ? Math.min(1, plants.workers / workersDesired) : 1);
  // The dialog counts FACILITIES (the multi-build lever); the API stays in
  // units. One facility = plantSizeForSector(sector) units; see facilityQuantum.ts
  // for why a "power station" is not one ₳92/day unit.
  const [count, setCount] = useState(1);
  const [compareStrategies, setCompareStrategies] = useState(false);
  const [selectedSite, setSelectedSite] = useState<{ id: string; name: string } | null>(null);
  if (!open && compareStrategies) setCompareStrategies(false);
  if (!open && selectedSite) setSelectedSite(null);
  const [financingChoice, setFinancingChoice] = useState<ConstructionFinanceChoice | null>(null);
  // Drop stale consent before a reopened dialog can submit the previous quote.
  if (!open && financingChoice !== null) setFinancingChoice(null);
  // Retain the entered count until the player edits it or uses a step control.
  const [countDraft, setCountDraft] = useState<string | null>(null);
  const invalidCount = countDraft !== null && count === 0;

  const vocab = facilityVocabulary(sectorType);
  const site = facilitySingular(sectorType);
  const sites = facilityPlural(sectorType);
  const strategyId = plants.strategyId;
  const unitsPerFacility = plantSizeForSector({
    sectorType,
    strategyId,
  });
  const maxFacilities = Math.max(
    1,
    Math.min(MAX_FACILITIES, Math.floor(MAX_BUILD_UNITS_PER_ORDER / unitsPerFacility))
  );

  /** Set the count from a control (not from typing) and drop any in-flight draft. */
  function commitCount(next: number) {
    setCount(clampCount(next, maxFacilities));
    setCountDraft(null);
  }

  /** Move by `base`, multiplied by whichever modifier keys are held. */
  function nudge(base: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const delta = base * stepMultiplier(e);
    setCount((c) => clampCount(c + delta, maxFacilities));
    setCountDraft(null);
  }

  const q = plants.buildQuote;
  const priceKnown = hasBuildPrice(q);
  const money = (anchor: number) => formatAmount(anchor);

  const preview = useMemo(() => {
    const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    const safeUnits = safeCount * unitsPerFacility;
    // C9: the server charges construction cost PLUS the cross-currency transfer
    // fee (`corpToSectorCountrySpread`). Quoting only `perUnitAnchor × units`
    // under-quoted every foreign build, and the affordability gate let the
    // player submit an order the server then refused for insufficient capital.
    // The commodity toll depends on the order size (it reads what the firm
    // could make AFTER the build), so the per-unit quote is re-priced here with
    // the same ramp the server uses rather than scaled linearly.
    const orderDominance = q.commodityToll
      ? dominanceMultiplierForOrder({
          localMultiplier: q.localDominanceMultiplier ?? 1,
          models: q.commodityToll.models,
          units: safeUnits,
        })
      : q.dominanceMultiplier;
    const dominanceScale = q.dominanceMultiplier > 0 ? orderDominance / q.dominanceMultiplier : 1;
    const construction = q.perUnitAnchor * safeUnits * dominanceScale;
    const financedConstruction =
      (q.financedPerUnitAnchor ?? q.perUnitAnchor) * safeUnits * dominanceScale;
    const tollRatio = q.commodityToll
      ? worstTollRatioForOrder(q.commodityToll.models, safeUnits)
      : 0;
    const tollModel = q.commodityToll
      ? q.commodityToll.models.reduce<(typeof q.commodityToll.models)[number] | null>(
          (worst, m) => {
            const r = (m.potentialUnits + m.yieldPerUnit * safeUnits) / m.demandUnits;
            const w = worst
              ? (worst.potentialUnits + worst.yieldPerUnit * safeUnits) / worst.demandUnits
              : -1;
            return r > w ? m : worst;
          },
          null
        )
      : null;
    const transferFee = construction * (q.fxSpreadRate ?? 0);
    const total = construction + transferFee;
    const financedTransferFee = financedConstruction * (q.fxSpreadRate ?? 0);
    const financedTotal = financedConstruction + financedTransferFee;
    const materialCost =
      q.materialPerUnitAnchor != null
        ? Math.min(construction, q.materialPerUnitAnchor * safeUnits)
        : construction;
    const policyFees = Math.max(0, construction - materialCost);
    const workersNeeded = plants.laborIntensity * safeUnits;
    const orderBuildTurns = pacedBuildTurns({
      baseTurns: plants.buildTurns,
      unitsOrdered: safeUnits,
      plantUnits: unitsPerFacility,
      queuedUndeliveredUnits: q.queuedUndeliveredUnits ?? 0,
    });
    return {
      safeCount,
      safeUnits,
      construction,
      financedConstruction,
      materialCost,
      policyFees,
      transferFee,
      total,
      financedTotal,
      orderBuildTurns,
      orderDominance,
      // What this order pays only because of the group's market share and
      // share of world demand: the build with both multipliers set to 1.
      sizeSurcharge: orderDominance > 1 ? construction * (1 - 1 / orderDominance) : 0,
      tollRatio,
      tollLabel: tollModel?.label ?? null,
      workersNeeded,
      affordable: total <= q.corpCapitalAnchor,
    };
  }, [count, unitsPerFacility, q, plants]);

  const arrivals = plannedArrivalTurns(
    preview.safeUnits,
    unitsPerFacility,
    preview.orderBuildTurns
  );
  const foundingMultiplier = q.foundingMultiplier ?? 1;
  const foundingDiscountPercent =
    foundingMultiplier > 0 && foundingMultiplier < 1
      ? Math.round((1 - foundingMultiplier) * 100)
      : 0;
  const maxAffordableFacilities = Math.floor(q.maxAffordableUnits / unitsPerFacility);
  const ownedFacilities =
    plants.plantCount ??
    plantsFromUnitsForSector({ sectorType, strategyId }, plants.capacityUnits ?? 0);
  const limitingOutput = plants.buildDemand ? limitingBuildOutput(plants.buildDemand) : null;
  const buyersRoomUnits = Math.max(
    0,
    plants.buildDemand ? (limitingOutput?.capacityUnits ?? 0) : (plants.measuredDemandGapUnits ?? 0)
  );
  // A profitable observed extraction pace cannot be scaled beyond finite deposits.
  const resourceSizingUnavailable = sectorType === "extraction";
  const sizing = recommendSectorExpansion({
    unitsPerFacility,
    measuredDemandUnits: plants.measuredDemandGapUnits ?? null,
    shareHeadroomUnits: buyersRoomUnits,
    // The measured quote already reserves every known build in this market.
    queuedUnits: 0,
    cashAnchor: q.corpCapitalAnchor,
    operatingReserveAnchor: plants.investment?.operatingReserveAnchor ?? null,
    indebted: plants.investment?.indebted === true,
    constrained:
      resourceSizingUnavailable ||
      plants.mothballed ||
      (plants.activeCapacityPercent ?? 100) < 100 ||
      plants.roomHeldByOwnIdle === true ||
      (workersDesired > 0 && plants.workers < workersDesired) ||
      (plants.truth?.deliveryLimitedFraction ?? 0) > 0 ||
      (plants.idleCauses ?? []).some((cause) => cause.units > 0 && cause.cause !== "other"),
    forecast: investmentForecastInput(plants, unitsPerFacility),
  });
  const pendingRequest = q.financing?.pendingRequest;
  const automaticSizingBlocked = financingChoice !== null || !!pendingRequest;
  const blockedByMothball = plants.mothballed;
  const affordable =
    priceKnown && (financingChoice ? financingChoice.affordable : preview.affordable);
  // Next turn's run once this build has taken its cash. A financed build only
  // spends the part the lender does not fund.
  const financedAnchor =
    financingChoice?.request && q.financing
      ? financingChoice.request.principal / (q.financing.localPerAnchor || 1)
      : 0;
  const activeTotal = financingChoice ? preview.financedTotal : preview.total;
  const cashAfter = q.corpCapitalAnchor - Math.max(0, activeTotal - financedAnchor);
  const afterBuild =
    affordable && preview.safeCount > 0 && (q.runningBillsAnchor ?? 0) > 0
      ? runAfterBuild({
          cash: q.corpCapitalAnchor,
          cost: Math.max(0, activeTotal - financedAnchor),
          billsPerTurn: q.runningBillsAnchor ?? 0,
          revenuePerTurn: q.runRevenueAnchor ?? 0,
        })
      : null;
  const sizingNote = !priceKnown
    ? t("missingBuildPrice")
    : resourceSizingUnavailable
      ? t("sizingResources")
      : automaticSizingBlocked
        ? t("sizingFinance")
        : sizing.reason
          ? t(`sizingReasons.${sizing.reason}`)
          : t("sizingReserve", { amount: money(sizing.reserveAnchor ?? 0) });
  const matchDemandOff =
    resourceSizingUnavailable || automaticSizingBlocked || sizing.demandFacilities < 1;
  const canSubmit =
    !pendingRequest &&
    !submitting &&
    !blockedByMothball &&
    preview.safeCount > 0 &&
    affordable &&
    (!financingChoice || !!financingChoice.request);

  const returns = buildReturnSummary(plants, preview.safeUnits, preview.orderBuildTurns);
  const firstOpeningTurns = arrivals?.firstInTurns ?? preview.orderBuildTurns;
  const marketRoomKnown = sectorType !== "logistics" && plants.measuredDemandGapUnits != null;
  const recommendation = Math.floor((plants.measuredDemandGapUnits ?? 0) / unitsPerFacility);
  const strategyRoom = plants.strategyBuildRoom;
  const strategyOptions =
    strategy?.availableStrategies.filter(
      (option) =>
        !option.locked && (strategySiteActions || Object.hasOwn(strategyRoom ?? {}, option.id))
    ) ?? [];
  const roomEstimate = t("roomRecommended", {
    count: recommendation,
    facility: site,
    facilities: sites,
  });
  const roomNote = plants.roomHeldByOwnIdle
    ? t("roomIdle")
    : limitingOutput
      ? t("roomLimitedBy", { commodity: COMMODITY_LABELS[limitingOutput.commodity] })
      : null;
  // Per-product buyers replace the single tightest-product count whenever the
  // funded order book is available.
  const showReadout = sectorType !== "logistics" && (plants.buildDemand?.length ?? 0) > 0;
  const hasCapEstimate =
    showReadout && plants.buildDemand?.some((row) => row.capHiddenUnmet != null);
  const staffShort = workersDesired > 0 && plants.workers < workersDesired;
  const poolShort = !!stateLabourMarket && poolOversubscribed(stateLabourMarket);
  const reserveRisk =
    afterBuild !== null &&
    (afterBuild.cutPercent > 0 ||
      afterBuild.cashAfter < OPERATING_RESERVE_TURNS * (q.runningBillsAnchor ?? 0));
  const loanPending = financingChoice !== null && !financingChoice.request;
  const freightStatus = isSourcingFreightState(freightState)
    ? freightLoadStatus(freightState.observedLoad, freightState.capacity)
    : null;
  const freightShort = freightStatus !== null && freightStatus.status !== "normal";

  if (open && selectedSite && strategySiteActions) {
    return (
      <StrategySiteBuildDialog
        strategy={selectedSite}
        sectorType={sectorType}
        stateName={stateName}
        actions={strategySiteActions}
        onClose={() => setSelectedSite(null)}
        submitting={submitting}
        errorMessage={errorMessage}
      />
    );
  }

  const financeControls = open && q.financing && (
    <ConstructionFinanceControls
      view={q.financing}
      totalAnchor={preview.financedTotal}
      cashTotalAnchor={preview.total}
      constructionAnchor={preview.financedConstruction}
      cashAnchor={q.corpCapitalAnchor}
      onChange={setFinancingChoice}
      busy={submitting}
      onWithdraw={onWithdrawFinancing}
    />
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      scrollable
      maxWidthClass="max-w-xl max-h-[calc(100dvh-4rem)] flex flex-col overflow-hidden"
      bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
      title={`${t("expansionTitle")} · ${sectorLabel}`}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 pb-4">
        {blockedByMothball && (
          <Warning>
            {capitalizeFacility(sites)} here are mothballed. Turn them back on before you add more.
          </Warning>
        )}

        <div>
          <label htmlFor="build-count" className="text-body-sm font-medium text-muted">
            {capitalizeFacility(sites)} to {vocab.buildVerb}
          </label>
          <div className="mt-2 grid grid-cols-[3rem_minmax(0,1fr)_3rem] gap-2 min-[400px]:flex min-[400px]:items-center">
            <StepButton
              label={`${vocab.buildVerb} 10 fewer ${sites}`}
              disabled={count <= 1}
              onClick={(e) => nudge(-10, e)}
              wide
              className="col-start-1 row-start-2"
            >
              −10
            </StepButton>
            <StepButton
              label={`${vocab.buildVerb} one fewer ${site}`}
              disabled={count <= 1}
              onClick={(e) => nudge(-1, e)}
              className="col-start-1 row-start-1 justify-self-center"
            >
              −
            </StepButton>
            <div className="col-start-2 row-span-2 row-start-1 flex min-w-0 flex-1 flex-col justify-center rounded-lg border border-card-border bg-background px-3 py-2 text-center min-[400px]:block">
              <input
                id="build-count"
                // Text, not number: the spinners and the scroll wheel nudge a
                // large order by accident, and `type="number"` refuses to report
                // a half-typed value.
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={countDraft ?? String(count)}
                onFocus={(e) => e.target.select()}
                onChange={(e) => {
                  const raw = e.target.value;
                  const entered = raw.trim();
                  const next = /^\d+$/.test(entered) ? Number(entered) : 0;
                  setCountDraft(raw);
                  setCount(next > 0 && next <= maxFacilities ? next : 0);
                }}
                aria-invalid={invalidCount}
                aria-describedby={invalidCount ? "build-count-error" : undefined}
                onKeyDown={(e) => {
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    nudge(1, e);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    nudge(-1, e);
                  } else if (e.key === "PageUp") {
                    e.preventDefault();
                    nudge(10, e);
                  } else if (e.key === "PageDown") {
                    e.preventDefault();
                    nudge(-10, e);
                  }
                }}
                className="w-full bg-transparent text-center rounded-md text-heading font-bold tabular-nums text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <p className="text-body-sm text-muted">{count === 1 ? site : sites}</p>
            </div>
            <StepButton
              label={`${vocab.buildVerb} one more ${site}`}
              onClick={(e) => nudge(1, e)}
              className="col-start-3 row-start-1 justify-self-center"
            >
              +
            </StepButton>
            <StepButton
              label={`${vocab.buildVerb} 10 more ${sites}`}
              onClick={(e) => nudge(10, e)}
              wide
              className="col-start-3 row-start-2"
            >
              +10
            </StepButton>
          </div>
          {invalidCount && (
            <p id="build-count-error" className="mt-2 text-body-sm text-error">
              {t("invalidBuildCount", { max: maxFacilities })}
            </p>
          )}
          {sectorType !== "logistics" && !pendingRequest && (
            <button
              type="button"
              onClick={() => commitCount(sizing.demandFacilities)}
              disabled={matchDemandOff}
              title={sizingNote}
              aria-describedby={hasCapEstimate ? "build-match-demand-basis" : undefined}
              className="mt-2 rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-semibold text-foreground hover:bg-card-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-40"
            >
              {t("matchDemand", {
                count: resourceSizingUnavailable
                  ? 0
                  : Math.min(maxFacilities, sizing.demandFacilities),
              })}
            </button>
          )}
          {sectorType !== "logistics" && (!pendingRequest || !priceKnown) && (
            <p className="mt-1 text-body-sm text-muted" data-testid="build-match-demand-line">
              {!priceKnown ? (
                <span className="text-warning" data-testid="build-forecast-reason">
                  {sizingNote}
                </span>
              ) : matchDemandOff ? (
                sizingNote
              ) : (
                t("roomRecommended", {
                  count: Math.min(maxFacilities, sizing.demandFacilities),
                  facility: site,
                  facilities: sites,
                })
              )}
            </p>
          )}
          {hasCapEstimate && !pendingRequest && (
            <p id="build-match-demand-basis" className="mt-1 text-body-sm text-muted">
              {t("matchDemandPaidOrders")}
            </p>
          )}
        </div>

        <dl className="grid grid-cols-2 gap-2 min-[480px]:grid-cols-4">
          <Stat
            label={t("buildTotal")}
            value={priceKnown && preview.safeCount > 0 ? money(activeTotal) : t("notAvailable")}
            tone={affordable ? "default" : "error"}
          />
          <Stat
            label={t("firstOpening")}
            value={
              preview.safeCount > 0 ? t("inTurns", { turns: firstOpeningTurns }) : t("notAvailable")
            }
          />
          <Stat
            label={t("profitPerTurn")}
            value={returns ? money(returns.profitPerTurn) : t("notAvailable")}
            tone={returns && returns.profitPerTurn <= 0 ? "warning" : "default"}
          />
          <Stat
            label={t("payback")}
            value={
              !returns
                ? t("notAvailable")
                : returns.paybackTurn != null
                  ? t("inTurns", { turns: returns.paybackTurn })
                  : t("noPayback")
            }
            tone={returns && returns.paybackTurn == null ? "warning" : "default"}
          />
        </dl>

        {!priceKnown && sectorType === "logistics" && (
          <p className="text-body-sm text-warning" data-testid="build-forecast-reason">
            {sizingNote}
          </p>
        )}
        {priceKnown && preview.safeCount > 0 && (
          <p className="text-body-sm" data-testid="build-cash-after">
            <span className="text-muted">{cashAfter >= 0 ? t("cashLeft") : t("cashShort")}</span>{" "}
            <span
              className={
                cashAfter < 0 ? "font-semibold text-error" : "font-semibold text-foreground"
              }
            >
              {money(Math.abs(cashAfter))}
            </span>
            {!returns && (
              <span className="ml-2 text-body-sm text-muted" data-testid="build-forecast-reason">
                {t(`forecastUnavailableReasons.${forecastBlocker(plants)}`, {
                  turns: plants.governor?.turnsRemaining ?? 0,
                })}
              </span>
            )}
          </p>
        )}
        {returns?.noExtraBuyers && returns.profitPerTurn <= 0 && preview.safeCount > 0 && (
          <p className="text-body-sm text-muted" data-testid="build-no-extra-buyers">
            {t("noExtraBuyersNote")}
          </p>
        )}

        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="text-body-sm text-muted" data-testid="build-room">
            {sectorType === "logistics"
              ? t("roomFreight")
              : showReadout
                ? (strategy?.currentStrategyName ?? "")
                : marketRoomKnown
                  ? [strategy?.currentStrategyName, roomEstimate, roomNote]
                      .filter(Boolean)
                      .join(" · ")
                  : t("roomUnknown")}
          </p>
          {strategyOptions.length > 1 && (
            <button
              type="button"
              onClick={() => setCompareStrategies((show) => !show)}
              aria-expanded={compareStrategies}
              aria-controls={compareStrategies ? "build-strategy-comparison" : undefined}
              className="text-body-sm font-semibold text-primary hover:underline"
            >
              {t("compareStrategies")}
            </button>
          )}
        </div>

        {showReadout && plants.buildDemand && (
          <BuildMarketReadout
            rows={plants.buildDemand}
            measuredRoomUnits={plants.measuredDemandGapUnits}
            unitsPerFacility={unitsPerFacility}
            site={site}
            sites={sites}
          />
        )}

        {compareStrategies && (
          <dl id="build-strategy-comparison" className="space-y-1 text-body-sm">
            {strategyOptions.map((option) => {
              const count =
                option.id === strategy?.currentStrategyId && marketRoomKnown
                  ? recommendation
                  : strategyRoom?.[option.id];
              return (
                <div key={option.id} className="flex justify-between gap-3">
                  <dt>{option.name}</dt>
                  <dd className="flex flex-wrap justify-end gap-x-3 gap-y-1 text-muted">
                    <span>
                      {count == null
                        ? t("notAvailable")
                        : t("roomRecommended", { count, facility: site, facilities: sites })}
                    </span>
                    {strategySiteActions && option.id !== strategy?.currentStrategyId && (
                      <button
                        type="button"
                        onClick={() => setSelectedSite(option)}
                        className="font-semibold text-primary hover:underline"
                        aria-label={t("buildStrategySiteTitle", { strategy: option.name })}
                      >
                        {t("siteBuild")}
                      </button>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}

        {freightShort && (
          <Warning testId="build-freight-warning">
            {t("warnFreight", {
              state: stateName ?? "This state",
              share: Math.round((freightStatus?.share ?? 0) * 100),
            })}
          </Warning>
        )}
        {staffShort && (
          <Warning>
            {poolShort
              ? t("warnLabourPool", { state: stateName ?? "This state" })
              : t("warnLabour", { percent: fmtPct(labourStaffingFactor) })}
          </Warning>
        )}
        {reserveRisk && afterBuild && (
          <Warning testId="run-after-build">
            {runAfterBuildMessage({
              cashAfterText: money(afterBuild.cashAfter),
              cutPercent: afterBuild.cutPercent,
              belowReserve:
                afterBuild.cashAfter < OPERATING_RESERVE_TURNS * (q.runningBillsAnchor ?? 0),
            })}
          </Warning>
        )}
        {priceKnown && !affordable && !financingChoice && (
          <Warning tone="error">
            You hold {money(q.corpCapitalAnchor)}.{" "}
            {maxAffordableFacilities > 0
              ? `${capitalizeFacility(vocab.buildVerb)} ${fmtUnits(maxAffordableFacilities)} ${
                  maxAffordableFacilities === 1 ? site : sites
                } or fewer.`
              : `You cannot afford a ${site} here right now.`}
          </Warning>
        )}

        {errorMessage && (
          <p className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-body-sm text-error">
            {errorMessage}
          </p>
        )}
        {priceKnown &&
          errorMessage &&
          onOverrideReserve &&
          reserveOverrideUnits === preview.safeUnits && (
            <Button
              variant="secondary"
              onClick={onOverrideReserve}
              disabled={submitting}
              isLoading={submitting}
            >
              {t("buildPastReserve")}
            </Button>
          )}

        {pendingRequest && financeControls}
        <details
          hidden={!priceKnown}
          className="group rounded-lg border border-card-border p-3"
          open={pendingRequest ? true : undefined}
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded text-body-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            {t("details")}
            <ChevronDown
              className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <div className="mt-3 space-y-4">
            <dl className="space-y-2 text-body-sm">
              <CostLeg
                label={t("baseOrderPrice")}
                value={formatFull(q.unitPriceAnchor * preview.safeUnits)}
                help={t("baseOrderPriceHelp")}
              />
              <CostLeg
                label={t("marketShareAdjustment")}
                value={fmtMult(preview.orderDominance)}
                help={
                  q.commodityToll && preview.tollLabel
                    ? t("marketShareDemandHelp", {
                        percent: Math.round(preview.tollRatio * 100),
                        product: preview.tollLabel,
                      })
                    : t("marketShareAdjustmentHelp")
                }
                muted={preview.orderDominance === 1}
              />
              <CostLeg
                label="Borrowing rates"
                value={fmtMult(q.rateMultiplier)}
                help="A high prime rate makes building cost more."
                muted={q.rateMultiplier === 1}
              />
              <CostLeg
                label="CEO business sense"
                value={fmtMult(q.acumenMultiplier)}
                help="A sharper CEO negotiates a better price."
                muted={q.acumenMultiplier === 1}
              />
              <CostLeg
                label="Local prices"
                value={fmtMult(q.hostPriceMultiplier)}
                help="An expensive region charges more for the same build."
                muted={q.hostPriceMultiplier === 1}
              />
              <CostLeg
                label="Your technology"
                value={fmtMult(q.techMultiplier)}
                help="Unlocked technology lowers the build price."
                muted={q.techMultiplier === 1}
              />
              {(q.expansionMultiplier ?? 1) !== 1 && (
                <CostLeg
                  label={t("expansionDiscount")}
                  value={fmtMult(q.expansionMultiplier ?? 1)}
                  help={t("expansionDiscountHelp")}
                />
              )}
              {q.liveBomMultiplier != null && q.liveBomMultiplier !== 1 && (
                <CostLeg
                  label={t("liveBomAdjustment")}
                  value={fmtMult(q.liveBomMultiplier)}
                  help={
                    (q.liveBomShare ?? 0) > 0 && (q.liveBomShare ?? 0) < 1
                      ? t("liveBomAdjustmentRampHelp", {
                          percent: Math.round((q.liveBomShare ?? 0) * 100),
                        })
                      : t("liveBomAdjustmentHelp")
                  }
                />
              )}
              {q.buildPriceScaleMultiplier != null && q.buildPriceScaleMultiplier !== 1 && (
                <CostLeg
                  label={t("buildPriceScale")}
                  value={
                    q.buildPriceScaleMultiplier === 1 / 9
                      ? "÷ 9"
                      : `×${q.buildPriceScaleMultiplier.toLocaleString("en-US", { maximumFractionDigits: 6 })}`
                  }
                  help={t("buildPriceScaleHelp")}
                />
              )}
              {q.materialPerUnitAnchor != null && preview.safeUnits > 0 && (
                <>
                  <CostLeg
                    label={t("materialSpendLabel")}
                    value={formatFull(preview.materialCost)}
                    help={t("materialSpendHelp")}
                  />
                  {preview.policyFees > 0 && (
                    <CostLeg
                      label={t("policyFeesLabel")}
                      value={formatFull(preview.policyFees)}
                      help={t("policyFeesHelp")}
                    />
                  )}
                </>
              )}
              <div className="flex items-center justify-between border-t border-card-border pt-2">
                <dt className="text-body-sm text-muted">{t("constructionSubtotal")}</dt>
                <dd className="text-body-sm font-semibold tabular-nums text-foreground">
                  {formatFull(preview.construction)}
                </dd>
              </div>
              {preview.sizeSurcharge > 0 && preview.safeUnits > 0 && (
                <CostLeg
                  label="Of this order, extra for your size"
                  value={money(preview.sizeSurcharge)}
                  help="Cost above the same build for a company without your market share. Subsidiaries count with their parent."
                />
              )}
              {preview.transferFee > 0 && (
                <CostLeg
                  label="Foreign transfer fee"
                  value={formatFull(preview.transferFee)}
                  help="Moving money into a country with a different currency costs a small fee."
                />
              )}
              {preview.transferFee > 0 && (
                <CostLeg
                  label={t("buildTotal")}
                  value={formatFull(preview.total)}
                  help={t("buildTotalWithFee")}
                />
              )}
            </dl>
            {foundingDiscountPercent > 0 && (
              <p className="text-body-sm text-muted" data-testid="founding-note">
                {t("foundingPriceNote", { percent: foundingDiscountPercent })}
              </p>
            )}
            <p className="text-body-sm text-muted">
              {t("currentFacilities", {
                count: ownedFacilities,
                facilities: ownedFacilities === 1 ? site : sites,
                units: plants.capacityUnits ?? 0,
              })}
              {" · "}
              {t("staffNeeded")}: {fmtUnits(preview.workersNeeded)}
              {" · "}
              {t("cashBalance", { amount: money(q.corpCapitalAnchor) })}
            </p>
            {(sectorType === "logistics" || !matchDemandOff) && (
              <p className="text-body-sm text-muted">{sizingNote}</p>
            )}
            {q.bomLines && q.bomLines.length > 0 && preview.safeCount > 0 && (
              <div className="rounded-md border border-card-border/70 bg-background/40 p-2.5">
                <p className="text-body-sm font-medium text-foreground">{t("bomHeading")}</p>
                <p className="mt-0.5 text-body-sm text-muted">{t("bomHelp")}</p>
                <dl className="mt-2 space-y-1 text-body-sm">
                  {q.bomLines.map((line) => (
                    <div key={line.commodity} className="flex items-center justify-between gap-2">
                      <dt className="truncate text-muted">
                        {COMMODITY_LABELS[line.commodity] ?? line.commodity}{" "}
                        <span className="text-muted">({Math.round(line.weight * 100)}%)</span>
                      </dt>
                      <dd className="shrink-0 tabular-nums text-foreground">
                        {formatFull(preview.materialCost * line.weight)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            {arrivals && (
              <p className="text-body-sm text-muted" data-testid="build-arrival">
                {t("arrivalLinear", { turns: arrivals.lastInTurns })}
              </p>
            )}
            {!pendingRequest && priceKnown && financeControls}
            <InvestmentForecast
              plants={plants}
              units={preview.safeUnits}
              buildTurns={preview.orderBuildTurns}
            />
          </div>
        </details>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 rounded-b-xl border-t border-card-border bg-card px-5 py-3">
        {loanPending && <p className="mr-auto text-body-sm text-muted">{t("reviewLoan")}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t("cancelBuild")}
          </Button>
          <Button
            variant="primary"
            onClick={() => onSubmit(preview.safeUnits, financingChoice?.request ?? undefined)}
            disabled={!canSubmit}
            isLoading={submitting}
          >
            {capitalizeFacility(vocab.buildVerb)} {fmtUnits(preview.safeCount)}{" "}
            {preview.safeCount === 1 ? site : sites}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Warning({
  children,
  tone = "warning",
  testId,
}: {
  children: React.ReactNode;
  tone?: "warning" | "error";
  testId?: string;
}) {
  const palette =
    tone === "error"
      ? "border-error/30 bg-error/10 text-error"
      : "border-warning/30 bg-warning/10 text-foreground";
  return (
    <p
      className={`flex items-start gap-2 rounded-md border px-2 py-1.5 text-body-sm ${palette}`}
      data-testid={testId}
    >
      <AlertTriangle
        className={`mt-0.5 h-4 w-4 shrink-0 ${tone === "error" ? "" : "text-warning"}`}
        aria-hidden
      />
      <span>{children}</span>
    </p>
  );
}

function Stat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "warning" | "error";
}) {
  const toneClass =
    tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : "text-foreground";
  return (
    <div className="min-w-0 rounded-lg border border-card-border bg-background/40 px-3 py-2">
      <dt className="text-body-sm text-muted">{label}</dt>
      <dd className={`text-body font-bold tabular-nums ${toneClass}`}>{value}</dd>
    </div>
  );
}

/**
 * One step control. Passes the click event up so the caller can read the
 * modifier keys off it; that is the whole shift/ctrl accelerator.
 */
function StepButton({
  label,
  onClick,
  disabled = false,
  wide = false,
  className = "",
  children,
}: {
  label: string;
  onClick: (e: React.MouseEvent) => void;
  disabled?: boolean;
  wide?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex h-11 shrink-0 items-center justify-center rounded-lg border border-card-border bg-background font-bold text-foreground transition-colors hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-40 ${
        wide ? "w-12 text-body-sm" : "w-11 text-body-lg"
      } ${className}`}
    >
      {children}
    </button>
  );
}

function CostLeg({
  label,
  value,
  help,
  muted = false,
}: {
  label: string;
  value: string;
  help: string;
  muted?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt
        className={`flex min-w-0 items-center gap-1 text-body-sm ${muted ? "text-muted" : "text-foreground"}`}
      >
        <span className="truncate">{label}</span>
        <span title={help} className="shrink-0">
          <Info className="h-3 w-3 text-muted" aria-label={help} />
        </span>
      </dt>
      <dd
        className={`shrink-0 text-body-sm tabular-nums ${muted ? "text-muted" : "text-foreground"}`}
      >
        {value}
      </dd>
    </div>
  );
}
