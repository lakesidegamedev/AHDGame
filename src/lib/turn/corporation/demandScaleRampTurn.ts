/**
 * Turn-side orchestrator for the opt-in M4 milestone-plateau demand-scale ramp
 * (`producerDemandScaleRampStage`: 0 = off, 1 = shadow measure, 2 = active).
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getBankId } from "@/lib/centralBank/helpers";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { nationalTightnessWorkerWeighted } from "@/lib/labour/labourMarket";
import type { FundedCountryBookRow } from "@/lib/market/producerMarket/fundedBookRules";
import {
  householdSpendingPowerOn,
  spendingPowerTopUps,
  type SpendingPowerPlant,
  type SpendingPowerStateInput,
} from "@/lib/market/producerMarket/householdSpendingPowerRules";
import type { NewHouseholdIncomeRow } from "@/lib/market/producerMarket/newHouseholdIncomeRules";
import type { MoneyMove, MoneyMoveLeg, MoneyMoveStatus } from "@/lib/banking/moneyMove";
import { conservedHouseholdSpendingPowerMoves } from "@/lib/market/producerMarket/liveFundingRules";
import {
  allocateConservedSpendingPower,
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
  p90PriceRatio: number;
  maxPriceRatio: number;
  shortageGoodShare: number;
  marketFillRate: number;
  profitableSectorShare: number;
  householdWalletTurns: number;
  laborTightness: number;
  extractionCeilingFactor: number;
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
  shortfall: number;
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
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  householdOpening: ReadonlyMap<string, number>;
  wageBillByWallet: ReadonlyMap<string, number>;
  priorStateByCountry?: Readonly<Record<string, DemandScaleRampCountryState>>;
  priorBooks?: readonly FundedCountryBookRow[];
}): DemandScaleRampTurnPlan | null {
  if (!demandScaleRampMeasureOn(input.env)) return null;
  const config = normalizeDemandScaleRampConfig(input.env);
  const active = demandScaleRampActive(input.env);
  const { lookups } = input;

  const activeVaByCountry = new Map<string, number>();
  const gdpMillionsByCountry = new Map<string, number>();
  const tightnessReadingsByCountry = new Map<
    string,
    Array<{ tightness: number | undefined; workers: number }>
  >();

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
    const tightness = lookups.labourTightnessByState?.get(stateId);
    const pop = Math.max(0, s.population ?? 0);
    if (tightness !== undefined && pop > 0) {
      const list = tightnessReadingsByCountry.get(countryId) ?? [];
      list.push({ tightness, workers: pop * 0.62 });
      tightnessReadingsByCountry.set(countryId, list);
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
    Array<{ profit?: number | null; extractionUtilization?: number | null }>
  >();
  for (const corp of lookups.corporations) {
    for (const sector of lookups.sectorsByCorp.get(corp._id.toString()) ?? []) {
      const countryId = String(sector.countryId ?? corp.countryId ?? "");
      if (!countryId) continue;
      const list = sectorsByCountry.get(countryId) ?? [];
      const profit =
        typeof sector.producerSettlement?.profit === "number"
          ? sector.producerSettlement.profit
          : null;
      const extUtil =
        typeof (sector as { extractionCapacityUtilization?: number })
          .extractionCapacityUtilization === "number"
          ? (sector as { extractionCapacityUtilization?: number }).extractionCapacityUtilization
          : null;
      list.push({ profit, extractionUtilization: extUtil });
      sectorsByCountry.set(countryId, list);
    }
  }

  const walletCashByCountry = new Map<string, number>();
  const walletWageByCountry = new Map<string, number>();
  for (const w of input.householdWallets.values()) {
    walletCashByCountry.set(
      w.countryId,
      (walletCashByCountry.get(w.countryId) ?? 0) +
        Math.max(0, input.householdOpening.get(w.accountId) ?? 0)
    );
    walletWageByCountry.set(
      w.countryId,
      (walletWageByCountry.get(w.countryId) ?? 0) +
        Math.max(0, input.wageBillByWallet.get(w.accountId) ?? 0)
    );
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
    const laborTightness =
      nationalTightnessWorkerWeighted(tightnessReadingsByCountry.get(countryId) ?? []) ?? 0;

    const activeVa = activeVaByCountry.get(countryId) ?? 0;
    const activeCapShare = gdpPerTurnAnchor > 0 ? activeVa / gdpPerTurnAnchor : 0;
    const priorScale = input.priorStateByCountry?.[countryId]?.demandScale ?? 0;
    const operatingScale = Math.max(activeCapShare, priorScale);
    const expectedPceInflow = operatingScale * config.targetHouseholdPceShare * gdpPerTurnAnchor;
    const householdTurnIncomeAnchor = Math.max(
      walletWageByCountry.get(countryId) ?? 0,
      expectedPceInflow
    );

    const telemetry = buildCountryRampTelemetry({
      countryId,
      activeCapacityVaAnchor: activeVa,
      bookGdpPerTurnAnchor: gdpPerTurnAnchor,
      priceRatios,
      priorBookRows: booksByCountry.get(countryId),
      sectors: sectorsByCountry.get(countryId),
      laborTightness,
      householdWalletCashAnchor: walletCashByCountry.get(countryId) ?? 0,
      householdTurnIncomeAnchor,
    });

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
      p90PriceRatio: telemetry.p90PriceRatio,
      maxPriceRatio: telemetry.maxPriceRatio,
      shortageGoodShare: telemetry.shortageGoodShare,
      marketFillRate: telemetry.marketFillRate,
      profitableSectorShare: telemetry.profitableSectorShare,
      householdWalletTurns: telemetry.householdWalletTurns,
      laborTightness: telemetry.laborTightness,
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

/**
 * Splits requested spending-power top-ups into conserved `externalBroadMoney`
 * allocations when `conserveM2` is enabled, returning zero overdraft and exact
 * per-wallet credited amounts.
 */
function allocateTurnConservedSpendingPower(input: {
  rows: readonly { walletId: string; countryId: string; amount: number }[];
  availableBroadMoneyAnchorByCountry: ReadonlyMap<string, number>;
}): ConservedSpendingPowerRow[] {
  return allocateConservedSpendingPower({
    requests: input.rows.map((r) => ({
      walletId: r.walletId,
      countryId: r.countryId,
      amountAnchor: r.amount,
    })),
    availableBroadMoneyAnchorByCountry: input.availableBroadMoneyAnchorByCountry,
  }).map((a) => ({
    walletId: a.walletId,
    countryId: a.countryId,
    amount: a.amountAnchor,
    shortfall: a.shortfallAnchor,
  }));
}

/** Resolves the effective country plant share when the M4 ramp is active. */
export function resolveRampPlantShare(
  plan: DemandScaleRampTurnPlan | null,
  countryId: string,
  baseShare: number,
  overlayShare?: number
): number {
  const rampShare = plan?.active ? plan.plantShareByCountry.get(countryId) : undefined;
  if (rampShare !== undefined) return Math.max(baseShare, rampShare);
  return overlayShare !== undefined ? Math.max(baseShare, overlayShare) : baseShare;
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
  const rawSpendingPowerRows =
    householdSpendingPowerOn(input.env) || input.plan?.active === true
      ? spendingPowerTopUps({
          wallets: [...input.householdWallets.values()],
          stateById: spendingPowerStates,
          localPerAnchorByCountry: localPerAnchorForPower,
          plantsByState: input.spendingPowerPlants,
          incomeByWallet: input.householdIncome,
          cashByWallet: input.householdOpening,
          turn: input.turn,
          startTurn: input.env.householdSpendingPowerStartTurn ?? input.turn,
          rampTurns: input.plan?.active ? 0 : input.env.householdSpendingPowerRampTurns,
          share: input.env.householdSpendingPowerShare,
          ...(input.plan?.active ? { shareByCountry: input.plan.spendingPowerShareByCountry } : {}),
        }).map((r) => ({ ...r, source: "spendingPower" as const, share: 0 }))
      : [];
  const conservesM2 = input.plan?.active === true && input.plan.config.conserveM2;
  const conservedSpendingPowerTransfers = conservesM2
    ? allocateTurnConservedSpendingPower({
        rows: rawSpendingPowerRows,
        availableBroadMoneyAnchorByCountry: input.availableBroadMoneyAnchorByCountry ?? new Map(),
      })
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
  for (const t of conservedSpendingPowerTransfers) {
    if (!(t.amount > 0)) continue;
    input.householdOpening.set(
      t.walletId,
      (input.householdOpening.get(t.walletId) ?? 0) + t.amount
    );
    newIncomeByWallet.set(t.walletId, (newIncomeByWallet.get(t.walletId) ?? 0) + t.amount);
  }
  const remainingBroadMoneyByCountry =
    conservedSpendingPowerTransfers.length > 0 && input.availableBroadMoneyAnchorByCountry
      ? (() => {
          const rem = new Map(input.availableBroadMoneyAnchorByCountry);
          for (const t of conservedSpendingPowerTransfers) {
            if (t.amount > 0)
              rem.set(t.countryId, Math.max(0, (rem.get(t.countryId) ?? 0) - t.amount));
          }
          return rem;
        })()
      : input.availableBroadMoneyAnchorByCountry;
  return {
    allNewIncomeRows,
    newHouseholdIncomeTotal,
    newIncomeByWallet,
    conservedSpendingPowerTransfers,
    remainingBroadMoneyByCountry,
  };
}

/**
 * Plans one atomic conserved spending-power move per country from
 * `centralBanks.externalBroadMoney` to state household wallets, mutating the
 * caller's `centralBankCashLocalById` snapshot downward so downstream household
 * bank-deposit withdrawals never race or overdraw the same pool.
 */
export function planConservedSpendingPowerMoves(input: {
  worldEpoch: string;
  turn: number;
  transfers: readonly ConservedSpendingPowerRow[];
  countryCurrency: ReadonlyMap<string, CurrencyCode>;
  rateOf: (code: string | null | undefined) => number;
  centralBankCashLocalById: Map<string, number>;
  /** Move keys already journaled by an earlier attempt of this turn (skip re-planning). */
  claimedMoveKeys?: ReadonlySet<string>;
}): MoneyMove[] {
  const byCountry = new Map<string, Array<{ walletId: string; amountLocal: number }>>();
  for (const t of input.transfers) {
    if (!(t.amount > 0)) continue;
    const currency = input.countryCurrency.get(t.countryId);
    if (!currency) continue;
    const rate = input.rateOf(currency);
    const list = byCountry.get(t.countryId) ?? [];
    list.push({ walletId: t.walletId, amountLocal: t.amount * rate });
    byCountry.set(t.countryId, list);
  }
  const rows: Parameters<typeof conservedHouseholdSpendingPowerMoves>[2][number][] = [];
  for (const [countryId, credits] of [...byCountry].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const key = `producer-hh-spending-power-transfer:${input.worldEpoch}:${input.turn}:${countryId}`;
    if (input.claimedMoveKeys?.has(key)) continue;
    const currency = input.countryCurrency.get(countryId);
    if (!currency) continue;
    const centralBankId = getBankId(countryId as CountryId);
    const availableLocal = input.centralBankCashLocalById.get(centralBankId) ?? 0;
    if (!(availableLocal > 0)) continue;
    rows.push({
      countryId,
      centralBankId,
      currencyCode: currency,
      localPerAnchor: input.rateOf(currency),
      centralBankCashLocal: availableLocal,
      credits,
    });
  }
  const moves = conservedHouseholdSpendingPowerMoves(input.worldEpoch, input.turn, rows);
  for (const move of moves) {
    const debitLeg = move.legs.find(
      (leg) => leg.kind === "debit" && leg.collection === "centralBanks"
    );
    if (debitLeg && debitLeg.kind === "debit" && debitLeg.filter?._id != null) {
      const bankId = String(debitLeg.filter._id);
      const cur = input.centralBankCashLocalById.get(bankId) ?? 0;
      input.centralBankCashLocalById.set(bankId, Math.max(0, cur - debitLeg.amount));
    }
  }
  return moves;
}

/**
 * Crash-recovery mirror of `recoverFloatPayoutMoves`: freezes any conserved
 * spending-power moves already claimed by an earlier attempt of this turn so
 * retries replay idempotently without move-mismatch errors or double debits.
 */
export async function recoverAndPlanConservedSpendingPowerMoves(
  db: Db,
  input: Omit<Parameters<typeof planConservedSpendingPowerMoves>[0], "claimedMoveKeys">
): Promise<MoneyMove[]> {
  const prefix = `producer-hh-spending-power-transfer:${input.worldEpoch}:${input.turn}:`;
  const journal = await bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    status: MoneyMoveStatus;
    legs: MoneyMoveLeg[];
  }>(db)
    .find(
      { _id: { $gte: prefix, $lt: prefix + "\uFFFF" } },
      { projection: { kind: 1, status: 1, legs: 1 } }
    )
    .toArray();
  const claimedMoveKeys = new Set(journal.map((record) => record._id));
  const resumed: MoneyMove[] = journal
    .filter((record) => record.status !== "rejected")
    .map((record) => ({
      key: record._id,
      kind: record.kind,
      turn: input.turn,
      legs: record.legs,
    }));
  for (const record of journal) {
    if (record.status === "applied" || record.status === "rejected") continue;
    const debitLeg = record.legs.find(
      (leg) => leg.kind === "debit" && leg.collection === "centralBanks"
    );
    if (debitLeg && debitLeg.kind === "debit" && debitLeg.filter?._id != null) {
      const bankId = String(debitLeg.filter._id);
      const cur = input.centralBankCashLocalById.get(bankId) ?? 0;
      input.centralBankCashLocalById.set(bankId, Math.max(0, cur - debitLeg.amount));
    }
  }
  const fresh = planConservedSpendingPowerMoves({ ...input, claimedMoveKeys });
  return [...resumed, ...fresh];
}
