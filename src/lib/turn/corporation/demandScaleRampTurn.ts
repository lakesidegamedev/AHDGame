/**
 * Turn-side orchestrator for the opt-in M4 milestone-plateau demand-scale ramp
 * (`producerDemandScaleRampStage`: 0 = off, 1 = shadow measure, 2 = active).
 */
import type { Db } from "mongodb";
import { getInflationTarget } from "@/lib/budget/inflation";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getBankId } from "@/lib/centralBank/helpers";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { logger } from "@/lib/observability/logger";
import { measureCorporateLaborPool, type EmploymentState } from "@/lib/labour/rules/employment";
import type { FundedCountryBookRow } from "@/lib/market/producerMarket/fundedBookRules";
import type { HouseholdSpec } from "@/lib/market/producerMarket/householdDemandRules";
import {
  FUNDED_BUYER_PRICE_HEADROOM,
  withHouseholdBidCeiling,
} from "@/lib/market/producerMarket/householdRules";
import {
  DEFAULT_HOUSEHOLD_PRICE_HEADROOM,
  resolveCountryNeutralRatePct,
} from "@/lib/market/producerMarket/tieredHouseholdDemandRules";
import {
  householdSpendingPowerOn,
  spendingPowerTopUps,
  type SpendingPowerPlant,
  type SpendingPowerStateInput,
} from "@/lib/market/producerMarket/householdSpendingPowerRules";
import { buildWorkingHouseholdDemandMultiplierByState } from "@/lib/market/producerMarket/rules/minimumWageDemandRules";
import type { NewHouseholdIncomeRow } from "@/lib/market/producerMarket/newHouseholdIncomeRules";
import {
  distributeProfits,
  type ProfitDistributionInput,
  type ProfitOwnerKind,
} from "@/lib/market/producerMarket/profitDistributionRules";
import {
  EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES,
  householdTransferAnnual,
} from "@/lib/market/producerMarket/publicBuyerRules";
import type { MoneyMove, MoneyMoveLeg, MoneyMoveStatus } from "@/lib/banking/moneyMove";
import {
  PRODUCER_ACCOUNTS,
  conservedHouseholdSpendingPowerMoves,
} from "@/lib/market/producerMarket/liveFundingRules";
import type { ConsumerDemandOverlay, HouseholdBankTransferRow } from "./consumerEconomyDemand";
import type { applyConsumerEconomyHouseholdFlows } from "./consumerEconomyTurnHelpers";
import {
  buildCountryRampTelemetry,
  demandScaleRampActive,
  demandScaleRampMeasureOn,
  normalizeDemandScaleRampConfig,
  stepDemandScaleRamp,
  type DemandScaleRampConfig,
  type DemandScaleRampCountryState,
  type DemandScaleRampDecision,
  type DemandScaleRampTripwire,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";
import type { CorporationLookups } from "./types";

export interface DemandScaleRampCountryTelemetryRecord {
  demandScale: number;
  activeCeiling: number;
  plateauIndex: number;
  greenStreakAtPlateau: number;
  leadMultiplier: number;
  brakeHeat: number;
  tripwireReason: DemandScaleRampTripwire | null;
  activeCapacityGdpShare: number;
  avgPriceRatio: number;
  medianPriceRatio: number;
  medianPriceDrift: number;
  p90PriceRatio: number;
  p90PriceDrift: number;
  maxPriceRatio: number;
  shortageGoodShare: number;
  marketFillRate: number;
  profitableSectorShare: number;
  householdWalletTurns: number;
  laborTightness: number | null;
  laborCoverage: number;
  extractionCeilingFactor: number;
}

export interface DemandScaleRampTurnContext {
  priorStateByCountry?: Readonly<Record<string, DemandScaleRampCountryState>>;
  priorBooks?: readonly FundedCountryBookRow[];
  liveHouseholdWalletCashAnchorByCountry?: ReadonlyMap<string, number>;
}

export interface LiveHouseholdWalletCashSnapshot {
  cashByCountry: Map<string, number>;
  cashByWallet: Map<string, number>;
  /** True when `cashByWallet` holds authoritative per-wallet opening balances. */
  hasWalletBalances: boolean;
  /** True when loaded from this turn's persisted pre-move opening snapshot (crash retry). */
  fromPersistedSnapshot: boolean;
}

export function rampOpeningWalletSnapshotId(worldEpoch: string): string {
  return `${worldEpoch}:ramp-wallet-opening`;
}

/**
 * Loads pre-move household wallet balances per budget country and per wallet
 * (anchor units). On crash retry, returns this turn's persisted pre-move
 * opening snapshot so no same-turn household flow can skew the measurement.
 */
export async function loadLiveHouseholdWalletCashAnchorByCountry(
  db: Db,
  input: {
    worldEpoch: string;
    turn: number;
    rates: ReadonlyMap<string, number>;
    budgetCountries?: ReadonlySet<string>;
  }
): Promise<LiveHouseholdWalletCashSnapshot> {
  const snapshotId = rampOpeningWalletSnapshotId(input.worldEpoch);
  const existingSnapshot = await producerHouseholdSourceCollection<{
    _id: string;
    turn?: number;
    byCountry?: Record<string, number>;
    byWallet?: Record<string, number>;
  }>(db).findOne({ _id: snapshotId }, { projection: { turn: 1, byCountry: 1, byWallet: 1 } });
  if (existingSnapshot?.turn === input.turn && existingSnapshot.byCountry) {
    const hasWalletBalances = existingSnapshot.byWallet != null;
    return {
      cashByCountry: new Map(
        Object.entries(existingSnapshot.byCountry).filter(
          ([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0
        )
      ),
      cashByWallet: hasWalletBalances
        ? new Map(
            Object.entries(existingSnapshot.byWallet!).filter(
              ([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 0
            )
          )
        : new Map(),
      hasWalletBalances,
      fromPersistedSnapshot: true,
    };
  }

  const accounts = await producerEconomyAccountsCollection<{
    _id: string;
    countryId?: string;
    currency?: string;
    cash?: number;
  }>(db)
    .find(
      { worldEpoch: input.worldEpoch, kind: "households" },
      { projection: { countryId: 1, currency: 1, cash: 1 } }
    )
    .toArray();

  const cashByCountry = new Map<string, number>();
  const cashByWallet = new Map<string, number>();
  const missingCurrencies = new Set<string>();
  for (const acct of accounts) {
    const countryId = acct.countryId;
    if (!countryId) continue;
    if (input.budgetCountries && !input.budgetCountries.has(countryId)) continue;
    const rate = acct.currency ? input.rates.get(acct.currency) : undefined;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
      missingCurrencies.add(acct.currency ?? "<missing>");
      continue;
    }
    const anchor = Math.max(0, acct.cash ?? 0) / rate;
    cashByCountry.set(countryId, (cashByCountry.get(countryId) ?? 0) + anchor);
    cashByWallet.set(String(acct._id), anchor);
  }
  if (missingCurrencies.size > 0) {
    logger.warn("demandScaleRamp", "skipped household wallets without observed exchange rate", {
      turn: input.turn,
      currencies: [...missingCurrencies].sort(),
    });
  }
  return { cashByCountry, cashByWallet, hasWalletBalances: true, fromPersistedSnapshot: false };
}

/**
 * Atomically records this turn's pre-move opening household wallet balances
 * before any same-turn household wallet transfer executes (idempotent per turn;
 * stored under its own `_id` so it never collides with `{ _id: worldEpoch }`).
 */
export async function persistRampOpeningWalletCashSnapshot(
  db: Db,
  input: {
    worldEpoch: string;
    turn: number;
    cashByCountry: ReadonlyMap<string, number>;
    cashByWallet?: ReadonlyMap<string, number>;
  }
): Promise<void> {
  const snapshotId = rampOpeningWalletSnapshotId(input.worldEpoch);
  const byCountry = Object.fromEntries(input.cashByCountry);
  const payload = {
    worldEpoch: input.worldEpoch,
    turn: input.turn,
    byCountry,
    ...(input.cashByWallet ? { byWallet: Object.fromEntries(input.cashByWallet) } : {}),
  };
  const col = producerHouseholdSourceCollection<{
    _id: string;
    worldEpoch?: string;
    turn?: number;
    byCountry?: Record<string, number>;
    byWallet?: Record<string, number>;
  }>(db);
  const updated = await col.updateOne(
    { _id: snapshotId, turn: { $ne: input.turn } },
    { $set: payload }
  );
  if (updated.matchedCount === 0) {
    await col.updateOne({ _id: snapshotId }, { $setOnInsert: payload }, { upsert: true });
  }
}

export interface DemandScaleRampTurnPlan {
  config: DemandScaleRampConfig;
  active: boolean;
  /** Next persisted state per country (written onto `producerHouseholdSource`). */
  nextStateByCountry: Record<string, DemandScaleRampCountryState>;
  /** Compact per-country diagnostics (written onto `producerMarketOutcomes`). */
  telemetryByCountry: Record<string, DemandScaleRampCountryTelemetryRecord>;
  /** Per-country decisions keyed by countryId. */
  decisionsByCountry: Map<string, DemandScaleRampDecision>;
  /** Unified plantShare overrides when `active === true` (empty in MEASURE mode). */
  plantShareByCountry: Map<string, number>;
  /** Per-country household spending-power shares when `active === true`. */
  spendingPowerShareByCountry: Map<string, number>;
  /** Residual wideEconomy order taper factor `(1 - demandScale)` when `active === true`. */
  wideEconomyFactorByCountry: Map<string, number>;
}

export interface ConservedSpendingPowerRow {
  walletId: string;
  countryId: string;
  amount: number;
}

/**
 * Evaluates the M4 demand-scale ramp for every budget country using already
 * pre-fetched turn lookups and prior-turn books (zero extra DB round-trips).
 */
export function evaluateDemandScaleRampForTurn(input: {
  turn: number;
  env: ProducerPhysicalEnv;
  lookups: CorporationLookups;
  states: ReadonlyArray<{ _id: unknown; countryId?: string; gdp?: number; population?: number }>;
  activePlantVaByState: ReadonlyMap<string, number>;
  extractionCeilingBySector?: ReadonlyMap<
    string,
    number | { utilization: number; weight?: number }
  >;
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  /** Pre-transfer opening wallet cash per wallet (anchor). */
  householdOpening: ReadonlyMap<string, number>;
  wageBillByWallet: ReadonlyMap<string, number>;
  /** Corporate owner classification (`planFundedClose`). */
  ownerKindByCompany?: ReadonlyMap<string, ProfitOwnerKind>;
  /** Opening corporate cash per account (anchor). */
  cashByCorp?: ReadonlyMap<string, number>;
  /** First sector wallet per corporation (`planFundedClose`). */
  firstWalletByCorp?: ReadonlyMap<string, { wallet: string }>;
  /** State welfare and public-float capital income overlay (anchor). */
  consumerOverlay?: Pick<
    ConsumerDemandOverlay,
    "stateWelfareTransfers" | "floatPoolAnchorByWallet"
  > | null;
  /** Expanded federal household transfer switch (`householdTransferFunding`). */
  stateBudgetsOn?: boolean;
  priorStateByCountry?: Readonly<Record<string, DemandScaleRampCountryState>>;
  priorBooks?: readonly FundedCountryBookRow[];
  liveHouseholdWalletCashAnchorByCountry?: ReadonlyMap<string, number>;
}): DemandScaleRampTurnPlan | null {
  if (!demandScaleRampMeasureOn(input.env)) return null;
  const config = normalizeDemandScaleRampConfig(input.env);
  const active = demandScaleRampActive(input.env);
  const { lookups } = input;

  const activeVaByCountry = new Map<string, number>();
  const gdpMillionsByCountry = new Map<string, number>();
  const employmentByCountry = new Map<string, (EmploymentState | undefined)[]>();

  for (const s of input.states) {
    const countryId = s.countryId;
    if (!countryId) continue;
    const stateId = String(s._id);
    const va = input.activePlantVaByState.get(stateId) ?? 0;
    if (va > 0) activeVaByCountry.set(countryId, (activeVaByCountry.get(countryId) ?? 0) + va);
    gdpMillionsByCountry.set(
      countryId,
      (gdpMillionsByCountry.get(countryId) ?? 0) + Math.max(0, s.gdp ?? 0)
    );
    if ((s.population ?? 0) > 0) {
      const employment = employmentByCountry.get(countryId) ?? [];
      employment.push(lookups.stateMetricsByState?.get(stateId)?.labourEmployment);
      employmentByCountry.set(countryId, employment);
    }
  }

  const booksByCountry = new Map<string, FundedCountryBookRow[]>();
  for (const row of input.priorBooks ?? []) {
    const list = booksByCountry.get(row.countryId) ?? [];
    list.push(row);
    booksByCountry.set(row.countryId, list);
  }

  const sectorsByCountry = new Map<
    string,
    Array<{
      profit?: number | null;
      extractionUtilization?: number | null;
      extractionWeight?: number | null;
    }>
  >();
  const operatingIncomeByCountry = new Map<string, number>();
  const profitRows: ProfitDistributionInput[] = [];
  for (const corp of lookups.corporations) {
    const corpId = corp._id.toString();
    const ownerKind = input.ownerKindByCompany?.get(corpId);
    let corpNetProfit = 0;
    for (const sector of lookups.sectorsByCorp.get(corpId) ?? []) {
      const countryId = String(sector.countryId ?? corp.countryId ?? "");
      if (!countryId) continue;
      const list = sectorsByCountry.get(countryId) ?? [];
      const settlement = sector.producerSettlement;
      const profit = typeof settlement?.profit === "number" ? settlement.profit : null;
      const extEntry = input.extractionCeilingBySector?.get(sector._id.toString());
      list.push({
        profit,
        extractionUtilization: typeof extEntry === "number" ? extEntry : extEntry?.utilization,
        extractionWeight: typeof extEntry === "number" ? undefined : extEntry?.weight,
      });
      sectorsByCountry.set(countryId, list);
      const settledPriorTurn =
        sector.mothballed !== true &&
        settlement != null &&
        (settlement.turn == null || settlement.turn === input.turn - 1);
      if (!settledPriorTurn) continue;
      const otherOperatingPaid = settlement.otherOperatingPaid;
      if (
        typeof otherOperatingPaid === "number" &&
        Number.isFinite(otherOperatingPaid) &&
        otherOperatingPaid > 0
      ) {
        operatingIncomeByCountry.set(
          countryId,
          (operatingIncomeByCountry.get(countryId) ?? 0) + otherOperatingPaid
        );
      }
      if (ownerKind === "ai" && profit !== null && Number.isFinite(profit)) {
        corpNetProfit += profit;
      }
    }
    if (ownerKind === "ai" && corpNetProfit > 0) {
      profitRows.push({
        accountId: corpId,
        kind: ownerKind,
        profit: corpNetProfit,
        cash: input.cashByCorp?.get(corpId) ?? 0,
        recipientAccountId: input.firstWalletByCorp?.get(corpId)?.wallet ?? null,
      });
    }
  }
  const aiDividendByCountry = new Map<string, number>();
  for (const transfer of distributeProfits(profitRows)) {
    if (transfer.reason !== "ai_dividend") continue;
    const recipientCountry = input.householdWallets.get(transfer.toAccountId)?.countryId;
    if (recipientCountry) {
      aiDividendByCountry.set(
        recipientCountry,
        (aiDividendByCountry.get(recipientCountry) ?? 0) + transfer.amount
      );
    }
  }

  const walletCashByCountry = new Map<string, number>();
  const walletIncomeByCountry = new Map<string, number>();
  for (const w of input.householdWallets.values()) {
    walletCashByCountry.set(
      w.countryId,
      (walletCashByCountry.get(w.countryId) ?? 0) +
        Math.max(0, input.householdOpening.get(w.accountId) ?? 0)
    );
    const wages = Math.max(0, input.wageBillByWallet.get(w.accountId) ?? 0);
    const floatIncome = Math.max(
      0,
      input.consumerOverlay?.floatPoolAnchorByWallet.get(w.accountId) ?? 0
    );
    walletIncomeByCountry.set(
      w.countryId,
      (walletIncomeByCountry.get(w.countryId) ?? 0) + wages + floatIncome
    );
  }
  const stateWelfareByCountry = new Map<string, number>();
  for (const row of input.consumerOverlay?.stateWelfareTransfers ?? []) {
    if (row.countryId && Number.isFinite(row.amount) && row.amount > 0) {
      stateWelfareByCountry.set(
        row.countryId,
        (stateWelfareByCountry.get(row.countryId) ?? 0) + row.amount
      );
    }
  }
  const federalTransferExtra =
    (input.stateBudgetsOn ?? (input.env.stateBudgetsStage ?? 0) >= 1)
      ? EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES
      : undefined;
  const federalTransferAnnualAnchorByCountry = new Map<string, number>();
  for (const b of lookups.federalBudgets) {
    const countryId = String(b.countryId);
    const code = resolveCountryCurrencyCode(b);
    const rate = (code && lookups.exchangeRatesByCurrency?.get(code)) || 1;
    const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    const annualLocal = householdTransferAnnual(b.spending?.byCategory, federalTransferExtra);
    if (annualLocal > 0) {
      federalTransferAnnualAnchorByCountry.set(
        countryId,
        (federalTransferAnnualAnchorByCountry.get(countryId) ?? 0) + annualLocal / safeRate
      );
    }
  }

  const globalPriceRatios = [...(lookups.priceRatioByCommodity?.values() ?? [])];

  const nextStateByCountry: Record<string, DemandScaleRampCountryState> = {};
  const telemetryByCountry: Record<string, DemandScaleRampCountryTelemetryRecord> = {};
  const decisionsByCountry = new Map<string, DemandScaleRampDecision>();
  const plantShareByCountry = new Map<string, number>();
  const spendingPowerShareByCountry = new Map<string, number>();
  const wideEconomyFactorByCountry = new Map<string, number>();

  const countries = [...new Set(lookups.federalBudgets.map((b) => String(b.countryId)))].sort();
  for (const countryId of countries) {
    const gdpPerTurnAnchor =
      (gdpToAnchor(gdpMillionsByCountry.get(countryId) ?? 0, countryId as never, lookups.preset) *
        1_000_000) /
      TURNS_PER_YEAR;
    const countryReachable = lookups.reachablePriceRatioByCountry?.get(countryId);
    const priceRatios =
      countryReachable && countryReachable.size > 0
        ? [...countryReachable.values()]
        : globalPriceRatios;
    const labor = measureCorporateLaborPool(
      employmentByCountry.get(countryId) ?? [],
      input.turn - 1
    );

    const activeVa = activeVaByCountry.get(countryId) ?? 0;
    const activeCapShare = gdpPerTurnAnchor > 0 ? activeVa / gdpPerTurnAnchor : 0;
    const priorScale = input.priorStateByCountry?.[countryId]?.demandScale ?? 0;
    const operatingScale = Math.max(activeCapShare, priorScale);
    const expectedPceInflow = operatingScale * config.targetHouseholdPceShare * gdpPerTurnAnchor;
    const federalTransferPerTurn =
      ((federalTransferAnnualAnchorByCountry.get(countryId) ?? 0) / TURNS_PER_YEAR) *
      operatingScale;
    const observedHouseholdTurnIncome =
      (walletIncomeByCountry.get(countryId) ?? 0) +
      (operatingIncomeByCountry.get(countryId) ?? 0) +
      (aiDividendByCountry.get(countryId) ?? 0) +
      (stateWelfareByCountry.get(countryId) ?? 0) +
      federalTransferPerTurn;
    const householdTurnIncomeAnchor = Math.max(observedHouseholdTurnIncome, expectedPceInflow);

    const liveWalletCash = input.liveHouseholdWalletCashAnchorByCountry?.get(countryId);
    const countryBudget = input.lookups.federalBudgets.find(
      (b) => String(b.countryId) === countryId
    );
    const expectedInflationPct =
      input.lookups.consumerInflationExpectationsEnabled === true
        ? (countryBudget?.economicFactors?.expectedInflation ??
          countryBudget?.economicFactors?.inflationRate)
        : undefined;
    const telemetry = buildCountryRampTelemetry({
      countryId,
      activeCapacityVaAnchor: activeVa,
      bookGdpPerTurnAnchor: gdpPerTurnAnchor,
      priceRatios,
      priorBookRows: booksByCountry.get(countryId),
      sectors: sectorsByCountry.get(countryId),
      ...labor,
      householdWalletCashAnchor: liveWalletCash ?? walletCashByCountry.get(countryId) ?? 0,
      householdTurnIncomeAnchor,
    });
    if (typeof expectedInflationPct === "number" && Number.isFinite(expectedInflationPct)) {
      const targetYear = input.env.currentYear ?? input.lookups.eraYear ?? null;
      telemetry.expectedInflationPct = expectedInflationPct;
      telemetry.targetInflationPct = getInflationTarget(countryId as CountryId, targetYear);
      telemetry.neutralPrimeRatePct = resolveCountryNeutralRatePct({
        countryId,
        eraYear: targetYear,
      });
      const livePrime = input.lookups.primeRateByCountry?.get(countryId);
      if (typeof livePrime === "number" && Number.isFinite(livePrime)) {
        telemetry.primeRatePct = livePrime;
      }
    }

    const decision = stepDemandScaleRamp(
      input.priorStateByCountry?.[countryId],
      telemetry,
      config,
      input.turn
    );

    nextStateByCountry[countryId] = decision.nextState;
    decisionsByCountry.set(countryId, decision);
    telemetryByCountry[countryId] = {
      demandScale: decision.demandScale,
      activeCeiling: decision.activeCeiling,
      plateauIndex: decision.nextState.plateauIndex,
      greenStreakAtPlateau: decision.nextState.greenStreakAtPlateau,
      leadMultiplier: decision.leadMultiplier,
      brakeHeat: decision.brakeHeat,
      tripwireReason: decision.tripwireReason,
      activeCapacityGdpShare: telemetry.activeCapacityGdpShare,
      avgPriceRatio: telemetry.avgPriceRatio,
      medianPriceRatio: telemetry.medianPriceRatio ?? telemetry.avgPriceRatio,
      medianPriceDrift: decision.medianPriceDrift,
      p90PriceRatio: telemetry.p90PriceRatio,
      p90PriceDrift: decision.p90PriceDrift,
      maxPriceRatio: telemetry.maxPriceRatio,
      shortageGoodShare: telemetry.shortageGoodShare,
      marketFillRate: telemetry.marketFillRate,
      profitableSectorShare: telemetry.profitableSectorShare,
      householdWalletTurns: telemetry.householdWalletTurns,
      laborTightness: telemetry.laborTightness,
      laborCoverage: labor.laborCoverage,
      extractionCeilingFactor: telemetry.extractionCeilingFactor,
    };

    if (active) {
      plantShareByCountry.set(countryId, decision.demandScale);
      spendingPowerShareByCountry.set(countryId, decision.householdSpendingPowerShare);
      wideEconomyFactorByCountry.set(countryId, decision.residualWideEconomyFactor);
    }
  }

  return {
    config,
    active,
    nextStateByCountry,
    telemetryByCountry,
    decisionsByCountry,
    plantShareByCountry,
    spendingPowerShareByCountry,
    wideEconomyFactorByCountry,
  };
}

/** Resolves the effective country plant share when the M4 ramp is active. */
export function resolveRampPlantShare(
  plan: Pick<DemandScaleRampTurnPlan, "active" | "plantShareByCountry"> | null,
  countryId: string,
  baseShare: number,
  overlayShare?: number
): number {
  const rampShare = plan?.active ? plan.plantShareByCountry.get(countryId) : undefined;
  return Math.max(baseShare, overlayShare ?? baseShare, rampShare ?? baseShare);
}

/**
 * Computes household spending-power top-ups (honoring per-country M4 ramp shares),
 * routes them into conserved `externalBroadMoney` transfers when `conserveM2` is on,
 * updates `householdOpening` / `newIncomeByWallet`, and returns the remaining
 * per-country broad money pool for downstream household bank moves.
 */
export function applyHouseholdSpendingPowerAndRamp(input: {
  turn: number;
  env: ProducerPhysicalEnv;
  plan: DemandScaleRampTurnPlan | null;
  lookups: CorporationLookups;
  states: ReadonlyArray<{
    _id: unknown;
    population?: number;
    workingAgePopulation?: number;
  }>;
  budgetCurrencyByCountry: ReadonlyMap<string, CurrencyCode>;
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  spendingPowerPlants: ReadonlyMap<string, readonly SpendingPowerPlant[]>;
  householdIncome: ReadonlyMap<string, number>;
  newHouseholdIncomeRows: readonly NewHouseholdIncomeRow[];
  availableBroadMoneyAnchorByCountry?: ReadonlyMap<string, number>;
  householdOpening: Map<string, number>;
  pensionTransfers?: readonly { walletId: string; amount: number }[];
}) {
  const localPerAnchorForPower = new Map(
    [...input.budgetCurrencyByCountry].flatMap(([countryId, code]) => {
      const rate = input.lookups.exchangeRatesByCurrency.get(code);
      return rate != null && Number.isFinite(rate) && rate > 0 ? [[countryId, rate] as const] : [];
    })
  );
  const spendingPowerStates = new Map<string, SpendingPowerStateInput>(
    input.states.map((s) => [
      String(s._id),
      {
        population: s.population ?? 0,
        workingAgePopulation: s.workingAgePopulation,
        medianIncomeLocal: input.lookups.stateMetricsByState?.get(String(s._id))?.economic
          ?.medianIncome?.value,
      },
    ])
  );
  const guard = input.env.pensionSupportGuardEnabled === true;
  const pensions = new Map<string, number>();
  if (guard) {
    for (const row of input.pensionTransfers ?? []) {
      pensions.set(row.walletId, (pensions.get(row.walletId) ?? 0) + row.amount);
    }
  }
  const adjustments = guard
    ? new Map(
        Array.from(
          input.householdWallets.values(),
          ({ accountId }) =>
            [accountId, { multiplier: 1, protectedPension: pensions.get(accountId) ?? 0 }] as const
        )
      )
    : undefined;
  const legacyUninsuredByState = new Map<string, number | undefined>();
  for (const w of input.householdWallets.values()) {
    legacyUninsuredByState.set(
      w.stateId,
      input.lookups.stateMetricsByState?.get(w.stateId)?.healthcare?.uninsuredRate?.value
    );
  }
  const demandMultiplierByState = buildWorkingHouseholdDemandMultiplierByState({
    states: [...input.householdWallets.values()],
    minWageRatioByCountry: input.env.labour?.minWageRatioByCountry,
    minWageRatioByState: input.lookups.minWageRatioByState,
    lawLeversByCountry: input.lookups.lawLeversByCountry,
    lawLeversByState: input.lookups.lawLeversByState,
    resetSignalsByState: input.lookups.resetMetricConsumerSignalsByState,
    politicalBoardByState: input.lookups.politicalBoardByState,
    legacyUninsuredByState,
  });
  const rawSpendingPowerRows =
    householdSpendingPowerOn(input.env) || input.plan?.active === true
      ? spendingPowerTopUps({
          wallets: [...input.householdWallets.values()],
          stateById: spendingPowerStates,
          localPerAnchorByCountry: localPerAnchorForPower,
          plantsByState: input.spendingPowerPlants,
          incomeByWallet: input.householdIncome,
          cashByWallet: input.householdOpening,
          adjustments,
          turn: input.turn,
          startTurn: input.env.householdSpendingPowerStartTurn ?? input.turn,
          rampTurns: input.plan?.active ? 0 : input.env.householdSpendingPowerRampTurns,
          share: input.env.householdSpendingPowerShare,
          ...(input.plan?.active ? { shareByCountry: input.plan.spendingPowerShareByCountry } : {}),
          ...(demandMultiplierByState.size > 0 ? { demandMultiplierByState } : {}),
        }).map((r) => ({ ...r, source: "spendingPower" as const, share: 0 }))
      : [];
  const conservesM2 = input.plan?.active === true && input.plan.config.conserveM2;
  const conservedSpendingPowerTransfers = conservesM2
    ? rawSpendingPowerRows.map(({ walletId, countryId, amount }) => ({
        walletId,
        countryId,
        amount,
      }))
    : [];
  const mintedSpendingPowerRows = conservesM2 ? [] : rawSpendingPowerRows;
  const allNewIncomeRows = [...input.newHouseholdIncomeRows, ...mintedSpendingPowerRows];
  const newHouseholdIncomeTotal = allNewIncomeRows.reduce((sum, r) => sum + r.amount, 0);
  const newIncomeByWallet = new Map<string, number>();
  for (const r of allNewIncomeRows) {
    input.householdOpening.set(
      r.walletId,
      (input.householdOpening.get(r.walletId) ?? 0) + r.amount
    );
    newIncomeByWallet.set(r.walletId, (newIncomeByWallet.get(r.walletId) ?? 0) + r.amount);
  }
  const baseHouseholdOpening = new Map(input.householdOpening);
  const baseNewIncomeByWallet = new Map(newIncomeByWallet);
  const plannedConservedByWallet = new Map<string, number>();
  for (const t of conservedSpendingPowerTransfers) {
    if (!(t.amount > 0)) continue;
    input.householdOpening.set(
      t.walletId,
      (input.householdOpening.get(t.walletId) ?? 0) + t.amount
    );
    newIncomeByWallet.set(t.walletId, (newIncomeByWallet.get(t.walletId) ?? 0) + t.amount);
    plannedConservedByWallet.set(
      t.walletId,
      (plannedConservedByWallet.get(t.walletId) ?? 0) + t.amount
    );
  }
  return {
    conservesM2,
    allNewIncomeRows,
    newHouseholdIncomeTotal,
    newIncomeByWallet,
    conservedSpendingPowerTransfers,
    remainingBroadMoneyByCountry: input.availableBroadMoneyAnchorByCountry,
    baseHouseholdOpening,
    baseNewIncomeByWallet,
    plannedConservedByWallet,
  };
}

export async function confirmedSpendingPowerTransfersAnchor(
  db: Db,
  worldEpoch: string,
  turn: number
): Promise<number> {
  const prefix = `producer-hh-spending-power-transfer:${worldEpoch}:${turn}:`;
  const records = await bankMoneyMovesCollection<{
    _id: string;
    status: MoneyMoveStatus;
    legs: (MoneyMoveLeg & { applied?: boolean })[];
  }>(db)
    .find(
      { _id: { $gte: prefix, $lt: prefix + "\uFFFF" }, status: "applied" },
      { projection: { legs: 1 } }
    )
    .toArray();
  return records.reduce(
    (total, record) =>
      total +
      record.legs.reduce((subtotal, leg) => {
        const rate = leg.valuation?.localPerAnchor;
        return leg.kind === "credit" &&
          leg.applied &&
          leg.collection === PRODUCER_ACCOUNTS &&
          typeof rate === "number" &&
          Number.isFinite(rate) &&
          rate > 0
          ? subtotal + leg.amount / rate
          : subtotal;
      }, 0),
    0
  );
}

export interface ConservedSpendingPowerReconciliation {
  confirmedCreditAnchorByWallet: ReadonlyMap<string, number>;
  remainingBroadMoneyAnchorByCountry: ReadonlyMap<string, number>;
  hadRejectedMove: boolean;
}

/**
 * Plans one journaled spending-power move per bank from
 * `centralBanks.externalBroadMoney` to state household wallets without mutating
 * caller cash snapshots before moves are confirmed applied.
 */
export function planConservedSpendingPowerMoves(input: {
  worldEpoch: string;
  turn: number;
  transfers: readonly ConservedSpendingPowerRow[];
  countryCurrency: ReadonlyMap<string, CurrencyCode>;
  rateOf: (code: string | null | undefined) => number;
  centralBankCashLocalById: ReadonlyMap<string, number>;
  /** Move keys already journaled by an earlier attempt of this turn (skip re-planning). */
  claimedMoveKeys?: ReadonlySet<string>;
}): MoneyMove[] {
  const byBank = new Map<
    string,
    {
      currency: CurrencyCode;
      credits: Array<{ walletId: string; amountLocal: number }>;
    }
  >();
  for (const t of input.transfers) {
    if (!(t.amount > 0)) continue;
    const currency = input.countryCurrency.get(t.countryId);
    if (!currency) continue;
    const bankId = getBankId(t.countryId as CountryId);
    const group = byBank.get(bankId) ?? { currency, credits: [] };
    if (group.currency !== currency)
      throw new Error("Conserved household funding must use each bank's shared currency");
    const rate = input.rateOf(currency);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Invalid FX rate for spending power currency ${currency}`);
    }
    group.credits.push({ walletId: t.walletId, amountLocal: t.amount * rate });
    byBank.set(bankId, group);
  }
  const rows: Parameters<typeof conservedHouseholdSpendingPowerMoves>[2][number][] = [];
  for (const [bankId, { currency, credits }] of [...byBank].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const key = `producer-hh-spending-power-transfer:${input.worldEpoch}:${input.turn}:${bankId}`;
    if (input.claimedMoveKeys?.has(key)) continue;
    const availableLocal = input.centralBankCashLocalById.get(bankId) ?? 0;
    if (!(availableLocal > 0)) continue;
    const rate = input.rateOf(currency);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Invalid FX rate for spending power currency ${currency}`);
    }
    rows.push({
      countryId: bankId,
      centralBankId: bankId,
      currencyCode: currency,
      localPerAnchor: rate,
      centralBankCashLocal: availableLocal,
      credits,
    });
  }
  return conservedHouseholdSpendingPowerMoves(input.worldEpoch, input.turn, rows);
}

/**
 * Applies conserved spending-power moves (freezing any already-journaled retry
 * legs), updates `centralBankCashLocalById` strictly from confirmed debits or
 * live DB balances on rejection, and returns confirmed per-wallet credits.
 */
export async function settleConservedSpendingPowerMoves(
  db: Db,
  input: {
    worldEpoch: string;
    turn: number;
    transfers: readonly ConservedSpendingPowerRow[];
    countryCurrency: ReadonlyMap<string, CurrencyCode>;
    rateOf: (code: string | null | undefined) => number;
    centralBankCashLocalById: Map<string, number>;
    apply: (
      moves: MoneyMove[],
      options: {
        tolerateRejected: boolean;
        onApplied: (move: MoneyMove) => void;
        conservedSpendingPowerBatchWorldEpoch?: string;
      }
    ) => Promise<void>;
  }
): Promise<ConservedSpendingPowerReconciliation> {
  const prefix = `producer-hh-spending-power-transfer:${input.worldEpoch}:${input.turn}:`;
  const journal = await bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    status: MoneyMoveStatus;
    legs: (MoneyMoveLeg & { applied?: boolean })[];
    producerBatchMoveKeys?: string[];
  }>(db)
    .find(
      { _id: { $gte: prefix, $lt: prefix + "\uFFFF" } },
      { projection: { kind: 1, status: 1, legs: 1, producerBatchMoveKeys: 1 } }
    )
    .toArray();
  const claimedMoveKeys = new Set(
    journal.flatMap((record) => record.producerBatchMoveKeys ?? [record._id])
  );
  const debitAlreadyAppliedKeys = new Set<string>();
  for (const record of journal) {
    const debitLeg = record.legs.find(
      (leg) => leg.kind === "debit" && leg.collection === "centralBanks"
    );
    if (record.status === "applied" || debitLeg?.applied === true) {
      debitAlreadyAppliedKeys.add(record._id);
    }
  }
  const resumed: MoneyMove[] = journal
    .filter((record) => record.status !== "rejected")
    .map((record) => ({
      key: record._id,
      kind: record.kind,
      turn: input.turn,
      legs: record.legs,
    }));
  const fresh = planConservedSpendingPowerMoves({ ...input, claimedMoveKeys });

  const appliedKeys = new Set<string>();
  const confirmedCreditAnchorByWallet = new Map<string, number>();
  const onApplied = (move: MoneyMove) => {
    appliedKeys.add(move.key);
    for (const leg of move.legs) {
      if (
        leg.kind === "credit" &&
        leg.collection === PRODUCER_ACCOUNTS &&
        typeof leg.filter?._id === "string"
      ) {
        const rate = leg.valuation?.localPerAnchor;
        if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
          confirmedCreditAnchorByWallet.set(
            leg.filter._id,
            (confirmedCreditAnchorByWallet.get(leg.filter._id) ?? 0) + leg.amount / rate
          );
        }
      }
    }
    if (!debitAlreadyAppliedKeys.has(move.key)) {
      const debitLeg = move.legs.find(
        (leg) => leg.kind === "debit" && leg.collection === "centralBanks"
      );
      if (debitLeg && debitLeg.kind === "debit" && debitLeg.filter?._id != null) {
        const bankId = String(debitLeg.filter._id);
        const cur = input.centralBankCashLocalById.get(bankId) ?? 0;
        input.centralBankCashLocalById.set(bankId, Math.max(0, cur - debitLeg.amount));
      }
    }
  };
  if (resumed.length) await input.apply(resumed, { tolerateRejected: true, onApplied });
  if (fresh.length)
    await input.apply(fresh, {
      tolerateRejected: true,
      onApplied,
      conservedSpendingPowerBatchWorldEpoch: input.worldEpoch,
    });

  const rejectedBankIds = new Set<string>();
  for (const move of [...resumed, ...fresh]) {
    if (appliedKeys.has(move.key)) continue;
    const debitLeg = move.legs.find(
      (leg) => leg.kind === "debit" && leg.collection === "centralBanks"
    );
    if (debitLeg && debitLeg.kind === "debit" && debitLeg.filter?._id != null) {
      rejectedBankIds.add(String(debitLeg.filter._id));
    }
  }
  if (rejectedBankIds.size > 0) {
    const liveBanks = await centralBanksCollection<{
      _id: string;
      externalBroadMoney?: number;
    }>(db)
      .find({ _id: { $in: [...rejectedBankIds] } }, { projection: { externalBroadMoney: 1 } })
      .toArray();
    const liveById = new Map(liveBanks.map((b) => [b._id, Math.max(0, b.externalBroadMoney ?? 0)]));
    for (const bankId of rejectedBankIds) {
      input.centralBankCashLocalById.set(bankId, liveById.get(bankId) ?? 0);
    }
  }

  const remainingBroadMoneyAnchorByCountry = new Map<string, number>();
  for (const [countryId, currency] of input.countryCurrency) {
    const bankId = getBankId(countryId as CountryId);
    const cashLocal = input.centralBankCashLocalById.get(bankId);
    if (cashLocal !== undefined) {
      remainingBroadMoneyAnchorByCountry.set(
        countryId,
        Math.max(0, cashLocal / input.rateOf(currency))
      );
    }
  }

  return {
    confirmedCreditAnchorByWallet,
    remainingBroadMoneyAnchorByCountry,
    hadRejectedMove: rejectedBankIds.size > 0,
  };
}

function mapsDiffer(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
  tol = 1e-4
): boolean {
  for (const [k, v] of a) {
    if (Math.abs(v - (b.get(k) ?? 0)) > tol) return true;
  }
  for (const [k, v] of b) {
    if (!a.has(k) && Math.abs(v) > tol) return true;
  }
  return false;
}

/** Returns the persisted shadow-vs-active state and telemetry fields for demand results. */
export function rampDemandResultFields(plan: DemandScaleRampTurnPlan | null) {
  if (!plan) return {};
  return {
    ...(plan.active
      ? { nextDemandScaleRampByCountry: plan.nextStateByCountry }
      : { nextDemandScaleRampShadowByCountry: plan.nextStateByCountry }),
    demandScaleRampTelemetry: plan.telemetryByCountry,
  };
}

/**
 * Rebuilds household specs, bank transfers, and opening cash strictly from
 * confirmed journaled conserved transfers whenever applied legs or remaining
 * broad money differ from the initial plan (rejection, rounding, or retry).
 */
export function reconcileRampHouseholdsWithConfirmedTransfers(input: {
  rampSpending: Pick<
    ReturnType<typeof applyHouseholdSpendingPowerAndRamp>,
    | "plannedConservedByWallet"
    | "remainingBroadMoneyByCountry"
    | "baseHouseholdOpening"
    | "baseNewIncomeByWallet"
  >;
  confirmed: ConservedSpendingPowerReconciliation;
  runHouseholdFlows: (
    opening: Map<string, number>,
    newIncome: ReadonlyMap<string, number>,
    broadMoney?: ReadonlyMap<string, number>
  ) => ReturnType<typeof applyConsumerEconomyHouseholdFlows>;
  publicTransitOn: boolean;
  demand: {
    households: HouseholdSpec[];
    householdBankTransfers: HouseholdBankTransferRow[];
    householdBankDepositsAnchor: number;
    householdBankWithdrawalsAnchor: number;
    nextHouseholdBankDepositByState: Record<string, number>;
    accounts: { id: string; cash: number }[];
    openingById: Map<string, number>;
  };
}): boolean {
  const { rampSpending } = input;
  const walletDiff = mapsDiffer(
    rampSpending.plannedConservedByWallet,
    input.confirmed.confirmedCreditAnchorByWallet
  );
  const poolDiff = rampSpending.remainingBroadMoneyByCountry
    ? mapsDiffer(
        rampSpending.remainingBroadMoneyByCountry,
        input.confirmed.remainingBroadMoneyAnchorByCountry
      )
    : false;
  if (!walletDiff && !poolDiff && !input.confirmed.hadRejectedMove) return false;

  const eligibleByKey = new Map<string, readonly string[]>();
  for (const h of input.demand.households) {
    for (const p of h.products) {
      const eligible = (p as { eligibleOfferIds?: readonly string[] }).eligibleOfferIds;
      if (eligible) eligibleByKey.set(`${h.accountId}|${p.commodity}|${p.book}`, eligible);
    }
  }

  const nextOpening = new Map(rampSpending.baseHouseholdOpening);
  const nextNewIncome = new Map(rampSpending.baseNewIncomeByWallet);
  for (const [walletId, amount] of input.confirmed.confirmedCreditAnchorByWallet) {
    if (!(amount > 0)) continue;
    nextOpening.set(walletId, (nextOpening.get(walletId) ?? 0) + amount);
    nextNewIncome.set(walletId, (nextNewIncome.get(walletId) ?? 0) + amount);
  }

  const rebuilt = input.runHouseholdFlows(
    nextOpening,
    nextNewIncome,
    input.confirmed.remainingBroadMoneyAnchorByCountry
  );
  if (rebuilt.tieredHouseholdSpecs.length > 0) {
    const withCeiling = withHouseholdBidCeiling(
      rebuilt.tieredHouseholdSpecs,
      FUNDED_BUYER_PRICE_HEADROOM / DEFAULT_HOUSEHOLD_PRICE_HEADROOM
    );
    const nextHouseholds = input.publicTransitOn
      ? withCeiling.map((h) => ({ ...h, stateFirstAfterHigherPriority: true }))
      : withCeiling;
    if (eligibleByKey.size > 0) {
      for (const h of nextHouseholds) {
        for (const p of h.products) {
          const eligible = eligibleByKey.get(`${h.accountId}|${p.commodity}|${p.book}`);
          if (eligible) (p as { eligibleOfferIds?: readonly string[] }).eligibleOfferIds = eligible;
        }
      }
    }
    input.demand.households = nextHouseholds;
  }
  input.demand.householdBankTransfers = rebuilt.householdBankTransfers;
  input.demand.householdBankDepositsAnchor = rebuilt.householdBankDepositsAnchor;
  input.demand.householdBankWithdrawalsAnchor = rebuilt.householdBankWithdrawalsAnchor;
  input.demand.nextHouseholdBankDepositByState = rebuilt.nextHouseholdBankDepositByState;
  for (const acct of input.demand.accounts) {
    const updated = nextOpening.get(acct.id);
    if (updated !== undefined) {
      acct.cash = updated;
      input.demand.openingById.set(acct.id, updated);
    }
  }
  return true;
}
