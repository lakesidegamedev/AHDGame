/**
 * Turn-side consumer-economy, state-budget, public-float, and native tiered
 * household overlay builder.
 *
 * Each pillar is independently toggleable:
 * - State budgets: enacted state welfare + federal/state healthcare coverage.
 * - Bank deposits & income tiers: emits native `HouseholdSpec` rows (preserving
 *   live demand curves, store routing, PRICE_HEADROOM, and climate energy) plus
 *   guarded bank transfers anchored to each country's own canonical neutral rate.
 * - Float income & external consumer: strictly opt-in, off by default.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { currencyForCountry } from "@/lib/currency/sectorFxSpread";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  CONSUMER_ECONOMY_BASKET,
  buildExternalConsumerMarketOrders,
  computeMacroConsumerScales,
  type ExternalConsumerOrderSpec,
  type StateMacroConsumerInput,
} from "@/lib/market/producerMarket/consumerEconomyRules";
import {
  planFloatIncomeToHouseholds,
  type BondPoolYieldInput,
  type EquityPoolYieldInput,
  type FloatHouseholdRecipient,
  type FloatPoolHouseholdTransfer,
} from "@/lib/market/producerMarket/floatIncomeDistributionRules";
import { computeHealthcareCoverageDemand } from "@/lib/market/producerMarket/healthcareCoverageRules";
import type { HouseholdSpec } from "@/lib/market/producerMarket/householdDemandRules";
import { HOUSEHOLD_CONSUMER_BASKET } from "@/lib/market/producerMarket/householdRules";
import type { PublicPurchaseLine } from "@/lib/market/producerMarket/publicBuyerRules";
import { carryLineKey } from "@/lib/market/producerMarket/publicCarryRules";
import type { MobilityHouseholdWeights } from "@/lib/market/producerMarket/rules/mobilityDemand";
import { shadowBook } from "@/lib/market/producerMarket/shadowCarryRules";
import {
  DEFAULT_HOUSEHOLD_PRICE_HEADROOM,
  planTieredHouseholdDemand,
  type TieredHouseholdPlanResult,
} from "@/lib/market/producerMarket/tieredHouseholdDemandRules";
import {
  stateWelfareTransferFunding,
  type StateWelfareTransferRow,
} from "@/lib/market/producerMarket/welfareTransferRules";
import {
  buildWorkingHouseholdDemandMultiplierByState,
  resolveHealthcareUninsuredPct,
} from "@/lib/market/producerMarket/rules/minimumWageDemandRules";
import type { CorporationLookups } from "./types";

const CONSUMER_GOODS = Object.keys(CONSUMER_ECONOMY_BASKET) as CommodityType[];

export interface StateRowForDemand {
  _id: unknown;
  countryId?: string;
  gdp?: number;
  population?: number;
}

export interface MarketPoolSnapshot {
  currencyCode: string;
  cashLocal: number;
  targetCashLocal: number;
  /** Lifetime `dividendsIn` (equity pool) or `couponsIn` (bond pool), local currency. */
  lifetimeYieldInLocal: number;
}

export interface HouseholdBankTransferRow {
  walletId: string;
  stateId: string;
  countryId: string;
  currencyCode: string;
  netDepositAnchor: number;
}

export interface ConsumerDemandOverlay {
  /** Guarded debits from equityMarketPools & bondMarketPools (only when floatIncome is enabled). */
  floatPoolTransfers: FloatPoolHouseholdTransfer[];
  /** Total real float pool transfers converted to anchor units. */
  floatPoolHouseholdIncomeAnchor: number;
  /** Per-wallet anchor additions from real float pool transfers. */
  floatPoolAnchorByWallet: Map<string, number>;
  /** Updated lifetime yield baselines to persist for exact next-turn delta tracking. */
  nextEquityDividendsInByCurrency: Record<string, number>;
  nextBondCouponsInByCurrency: Record<string, number>;
  /** Residual external national consumer orders (`wide:<country>`, only when externalConsumer is enabled). */
  externalConsumerOrders: ExternalConsumerOrderSpec[];
  /** State-level welfare / social / direct-payment transfers directly to each state's household wallet. */
  stateWelfareTransfers: StateWelfareTransferRow[];
  /** Native `HouseholdSpec` rows routed through `householdPurchaseOrders` (stores, demand curve, headroom). */
  tieredHouseholdSpecs: HouseholdSpec[];
  /** Per-state tiered household plans (diagnostics & hardship). */
  tieredHouseholdPlans: TieredHouseholdPlanResult[];
  /** Guarded bank deposit (>0) or withdrawal (<0) transfers between household wallets & centralBanks.externalBroadMoney. */
  householdBankTransfers: HouseholdBankTransferRow[];
  /** Total positive bank deposits leaving household wallets this turn (anchor, for conservation sink). */
  householdBankDepositsAnchor: number;
  /** Total bank withdrawals entering household wallets this turn (anchor, for conservation source). */
  householdBankWithdrawalsAnchor: number;
  /** Updated per-state household bank deposit balances to persist for next turn (anchor). */
  nextHouseholdBankDepositByState: Record<string, number>;
  /** Per-country active-capacity macro plant share (0..1). */
  effectiveShareByCountry: Map<string, number>;
  /** Per-state macro household consumer spending per turn (anchor). */
  macroIncomeByState: Map<string, number>;
  /** Private out-of-pocket healthcare access factor per state (0.3..1.0). */
  privateHealthcareAccessByState: Map<string, number>;
  /** Additional public-buyer lines per country for federal + state healthcare coverage. */
  healthcarePublicLinesByCountry: Map<string, PublicPurchaseLine[]>;
}

function currencyCodeForCountry(lookups: CorporationLookups, countryId: string): string {
  const budget = lookups.federalBudgets.find((b) => String(b.countryId) === countryId);
  const active = budget && resolveCountryCurrencyCode(budget);
  if (active) return active;
  if (lookups.preset && countryId in COUNTRY_CURRENCY_MAP) {
    return getSeedCurrencyCode(countryId as CountryId, lookups.preset);
  }
  return currencyForCountry(countryId) || "USD";
}

function fxRateForCountry(lookups: CorporationLookups, countryId: string): number {
  const code = currencyCodeForCountry(lookups, countryId);
  return fxRateForCurrency(lookups, code);
}

function fxRateForCurrency(lookups: CorporationLookups, currencyCode: string): number {
  const rate = lookups.exchangeRatesByCurrency.get(currencyCode as never);
  if (rate != null && Number.isFinite(rate) && rate > 0) return rate;
  throw new Error(`Missing valid FX rate for consumer demand currency ${currencyCode}`);
}

function inflationByCountry(lookups: CorporationLookups): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of lookups.federalBudgets) {
    const ef = b.economicFactors as { inflationRate?: number; inflation?: number } | undefined;
    const inf = ef?.inflationRate ?? ef?.inflation;
    if (typeof inf === "number" && Number.isFinite(inf)) out.set(String(b.countryId), inf);
  }
  return out;
}

function expectedInflationByCountry(lookups: CorporationLookups): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of lookups.federalBudgets) {
    const exp = b.economicFactors?.expectedInflation;
    if (typeof exp === "number" && Number.isFinite(exp)) out.set(String(b.countryId), exp);
  }
  return out;
}

function avgConsumerPriceRatio(lookups: CorporationLookups, stateId: string): number {
  const stateRatios = lookups.statePriceRatioByState?.get(stateId);
  let weighted = 0;
  let totalWeight = 0;
  for (const c of CONSUMER_GOODS) {
    const w = CONSUMER_ECONOMY_BASKET[c] ?? 0;
    if (!(w > 0)) continue;
    const r = stateRatios?.get(c) ?? lookups.priceRatioByCommodity.get(c) ?? 1;
    if (Number.isFinite(r) && r > 0) {
      weighted += w * r;
      totalWeight += w;
    }
  }
  return totalWeight > 0 ? weighted / totalWeight : 1;
}

/**
 * Builds the modular consumer-economy overlay (state welfare, federal+state
 * healthcare coverage, optional float capital income, and optional external
 * consumer buyer).
 */
export function buildConsumerEconomyOverlay(input: {
  consumerShare: number;
  enableStateBudgets?: boolean;
  enableFloatIncome?: boolean;
  enableExternalConsumer?: boolean;
  enableBankDeposits?: boolean;
  enableIncomeTiers?: boolean;
  wholeUnits?: boolean;
  priceHeadroom?: number;
  useDemandCurve?: boolean;
  incomeIndexByState?: ReadonlyMap<string, number>;
  tagCountry?: (countryId: string | undefined) => { countryId?: string };
  basket?: Readonly<Partial<Record<CommodityType, number>>>;
  lookups: CorporationLookups;
  states: readonly StateRowForDemand[];
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  activePlantVaByState: ReadonlyMap<string, number>;
  activeConsumerOutputByState?: ReadonlyMap<string, number>;
  openingCaptureByCountry?: ReadonlyMap<string, number>;
  equityPools?: readonly MarketPoolSnapshot[];
  bondPools?: readonly MarketPoolSnapshot[];
  priorEquityDividendsInByCurrency?: Readonly<Record<string, number>>;
  priorBondCouponsInByCurrency?: Readonly<Record<string, number>>;
  priorHouseholdBankDepositByState?: Readonly<Record<string, number>>;
  centralBankExternalBroadMoneyByCountry?: ReadonlyMap<string, number>;
  walletCashByWallet?: ReadonlyMap<string, number>;
  wageIncomeByWallet?: ReadonlyMap<string, number>;
  federalTransferByWallet?: ReadonlyMap<string, number>;
  skipTieredPlanning?: boolean;
  wideEconomyAccountId?: (countryId: string) => string;
  referencePrice?: (commodity: CommodityType, stateId: string) => number | null;
}): ConsumerDemandOverlay {
  const { lookups, consumerShare } = input;
  const stateBudgetsOn = input.enableStateBudgets ?? consumerShare > 0;
  const floatIncomeOn = input.enableFloatIncome === true;
  const externalConsumerOn = input.enableExternalConsumer === true;
  const bankDepositsOn = input.enableBankDeposits ?? consumerShare > 0;
  const incomeTiersOn = input.enableIncomeTiers ?? consumerShare > 0;
  const stateBudgetShare = stateBudgetsOn ? (consumerShare > 0 ? consumerShare : 1) : 0;

  const stateById = new Map<string, StateRowForDemand>();
  for (const s of input.states) stateById.set(String(s._id), s);

  const macroStates: StateMacroConsumerInput[] = [];
  const stateEntriesForOrders: Array<{ stateId: string; countryId: string; weight: number }> = [];
  const seenStates = new Set<string>();
  const activePlantVaByCurrencyLocal = new Map<string, number>();

  for (const w of input.householdWallets.values()) {
    seenStates.add(w.stateId);
    const row = stateById.get(w.stateId);
    const metrics = lookups.stateMetricsByState?.get(w.stateId);
    const ccy = currencyCodeForCountry(lookups, w.countryId);
    const rate = fxRateForCountry(lookups, w.countryId);
    const population = row?.population ?? lookups.statePopulationByState?.get(w.stateId) ?? 0;
    const localMedian = metrics?.economic?.medianIncome?.value;
    const medianIncomeAnchor =
      typeof localMedian === "number" && Number.isFinite(localMedian) && localMedian > 0
        ? localMedian / rate
        : 0;
    const gdpAnchorPerTurn =
      row?.gdp && row.gdp > 0
        ? (gdpToAnchor(row.gdp, w.countryId as never, lookups.preset) * 1_000_000) / TURNS_PER_YEAR
        : 0;
    const stateVa = input.activePlantVaByState.get(w.stateId) ?? 0;
    activePlantVaByCurrencyLocal.set(
      ccy,
      (activePlantVaByCurrencyLocal.get(ccy) ?? 0) + Math.max(0, stateVa) * rate
    );
    macroStates.push({
      stateId: w.stateId,
      countryId: w.countryId,
      population,
      medianIncomeAnchor,
      gdpAnchorPerTurn,
      laborParticipationPct: metrics?.economic?.laborParticipation?.value,
      unemploymentRatePct: metrics?.economic?.unemploymentRate?.value,
      activePlantValueAddedAnchor: stateVa,
      activeConsumerOutputAnchor: input.activeConsumerOutputByState?.get(w.stateId) ?? 0,
      consumerPriceRatio: avgConsumerPriceRatio(lookups, w.stateId),
    });
  }

  const activeCountries = new Set(macroStates.map((s) => s.countryId));
  for (const s of input.states) {
    const stateId = String(s._id);
    if (!s.countryId || !activeCountries.has(s.countryId) || seenStates.has(stateId)) continue;
    const metrics = lookups.stateMetricsByState?.get(stateId);
    const rate = fxRateForCountry(lookups, s.countryId);
    const population = s.population ?? lookups.statePopulationByState?.get(stateId) ?? 0;
    const localMedian = metrics?.economic?.medianIncome?.value;
    const medianIncomeAnchor =
      typeof localMedian === "number" && Number.isFinite(localMedian) && localMedian > 0
        ? localMedian / rate
        : 0;
    const gdpAnchorPerTurn =
      s.gdp && s.gdp > 0
        ? (gdpToAnchor(s.gdp, s.countryId as never, lookups.preset) * 1_000_000) / TURNS_PER_YEAR
        : 0;
    macroStates.push({
      stateId,
      countryId: s.countryId,
      population,
      medianIncomeAnchor,
      gdpAnchorPerTurn,
      laborParticipationPct: metrics?.economic?.laborParticipation?.value,
      unemploymentRatePct: metrics?.economic?.unemploymentRate?.value,
      activePlantValueAddedAnchor: 0,
      activeConsumerOutputAnchor: 0,
      consumerPriceRatio: avgConsumerPriceRatio(lookups, stateId),
    });
  }

  const macroResult = computeMacroConsumerScales({
    states: macroStates,
    turnsPerYear: TURNS_PER_YEAR,
    openingCaptureByCountry: input.openingCaptureByCountry,
    share: Math.max(consumerShare, stateBudgetShare, floatIncomeOn ? 1 : 0),
  });

  // 1. Optional opt-in float capital income (disabled by default; strictly capped to plant scale).
  const recipients: FloatHouseholdRecipient[] = [];
  const sovereignShareByCurrencyNum = new Map<string, number>();
  const sovereignShareByCurrencyDen = new Map<string, number>();
  for (const w of input.householdWallets.values()) {
    const ccy = currencyCodeForCountry(lookups, w.countryId);
    const weight =
      macroResult.macroIncomeByState.get(w.stateId) ??
      Math.max(1, stateById.get(w.stateId)?.gdp ?? 1);
    const safeWeight = weight > 0 ? weight : 1;
    recipients.push({
      walletId: w.accountId,
      stateId: w.stateId,
      countryId: w.countryId,
      currencyCode: ccy,
      weight: safeWeight,
    });
    const share = macroResult.effectiveShareByCountry.get(w.countryId) ?? 0;
    sovereignShareByCurrencyNum.set(
      ccy,
      (sovereignShareByCurrencyNum.get(ccy) ?? 0) + share * safeWeight
    );
    sovereignShareByCurrencyDen.set(ccy, (sovereignShareByCurrencyDen.get(ccy) ?? 0) + safeWeight);
    stateEntriesForOrders.push({
      stateId: w.stateId,
      countryId: w.countryId,
      weight: safeWeight,
    });
  }

  const nextEquityDividendsInByCurrency: Record<string, number> = {};
  const nextBondCouponsInByCurrency: Record<string, number> = {};
  const floatPoolAnchorByWallet = new Map<string, number>();
  let floatPoolHouseholdIncomeAnchor = 0;
  let floatPoolTransfers: FloatPoolHouseholdTransfer[] = [];

  if (floatIncomeOn) {
    const equityPoolInputs: EquityPoolYieldInput[] = [];
    for (const p of input.equityPools ?? []) {
      nextEquityDividendsInByCurrency[p.currencyCode] = p.lifetimeYieldInLocal;
      const prev = input.priorEquityDividendsInByCurrency?.[p.currencyCode];
      const newDividendsLocal =
        typeof prev === "number" && Number.isFinite(prev)
          ? Math.max(0, p.lifetimeYieldInLocal - prev)
          : 0;
      const plantVaLocal = activePlantVaByCurrencyLocal.get(p.currencyCode) ?? 0;
      equityPoolInputs.push({
        currencyCode: p.currencyCode,
        cashLocal: p.cashLocal,
        targetCashLocal: p.targetCashLocal,
        newDividendsLocal,
        ...(plantVaLocal > 0 ? { maxPayoutLocal: plantVaLocal * 0.5 } : {}),
      });
    }

    const bondPoolInputs: BondPoolYieldInput[] = [];
    for (const p of input.bondPools ?? []) {
      nextBondCouponsInByCurrency[p.currencyCode] = p.lifetimeYieldInLocal;
      const prev = input.priorBondCouponsInByCurrency?.[p.currencyCode];
      const deltaCouponsLocal =
        typeof prev === "number" && Number.isFinite(prev)
          ? Math.max(0, p.lifetimeYieldInLocal - prev)
          : 0;
      const sched = lookups.scheduledFloatBondCouponsByCurrency?.get(p.currencyCode);
      const schedCorp = sched?.corporateLocal ?? 0;
      const schedSov = sched?.sovereignLocal ?? 0;
      const schedTotal = schedCorp + schedSov;
      const corpRatio = schedTotal > 0 ? schedCorp / schedTotal : 0;
      const num = sovereignShareByCurrencyNum.get(p.currencyCode) ?? 0;
      const den = sovereignShareByCurrencyDen.get(p.currencyCode) ?? 0;
      const sovereignPlantShare = den > 0 ? num / den : 0;
      const plantVaLocal = activePlantVaByCurrencyLocal.get(p.currencyCode) ?? 0;
      bondPoolInputs.push({
        currencyCode: p.currencyCode,
        cashLocal: p.cashLocal,
        targetCashLocal: p.targetCashLocal,
        newCorporateCouponsLocal: deltaCouponsLocal * corpRatio,
        newSovereignCouponsLocal: deltaCouponsLocal * (1 - corpRatio),
        sovereignPlantShare,
        ...(plantVaLocal > 0 ? { maxPayoutLocal: plantVaLocal * 0.5 } : {}),
      });
    }

    const floatPlan = planFloatIncomeToHouseholds({
      equityPools: equityPoolInputs,
      bondPools: bondPoolInputs,
      recipients,
      share: 1,
    });
    floatPoolTransfers = floatPlan.transfers;
    for (const transfer of floatPlan.transfers) {
      const rate = fxRateForCurrency(lookups, transfer.currencyCode);
      for (const c of transfer.credits) {
        const anchor = c.amountLocal / rate;
        if (!(anchor > 0)) continue;
        floatPoolAnchorByWallet.set(
          c.walletId,
          (floatPoolAnchorByWallet.get(c.walletId) ?? 0) + anchor
        );
        floatPoolHouseholdIncomeAnchor += anchor;
      }
    }
  }

  // 2. Federal + state healthcare coverage routed to each state's consumers (when stateBudgetsOn).
  const healthcarePublicLinesByCountry = new Map<string, PublicPurchaseLine[]>();
  const privateHealthcareAccessByState = new Map<string, number>();
  let stateWelfareTransfers: StateWelfareTransferRow[] = [];

  if (stateBudgetsOn) {
    const federalBudgets = lookups.federalBudgets.map((b) => {
      const countryId = String(b.countryId);
      const rate = fxRateForCountry(lookups, countryId);
      const byCat = b.spending?.byCategory as Record<string, number> | undefined;
      const rawHealth =
        typeof byCat?.healthcare === "number"
          ? byCat.healthcare
          : typeof byCat?.health === "number"
            ? byCat.health
            : 0;
      return {
        countryId,
        federalHealthcareAnnualAnchor: rawHealth > 0 ? rawHealth / rate : 0,
        effectiveScale: macroResult.effectiveShareByCountry.get(countryId) ?? 0,
      };
    });

    const healthcareStates = input.states
      .filter((s) => !!s.countryId)
      .map((s) => {
        const stateId = String(s._id);
        const countryId = String(s.countryId);
        const rate = fxRateForCountry(lookups, countryId);
        const rawStateHealth = lookups.stateHealthcareSpendingByState?.get(stateId) ?? 0;
        const population = s.population ?? lookups.statePopulationByState?.get(stateId) ?? 0;
        const uninsuredRatePct = resolveHealthcareUninsuredPct({
          resetCoverageRate: lookups.resetMetricConsumerSignalsByState?.get(stateId)?.coverageRate,
          politicalUniversalCare:
            lookups.politicalBoardByState?.get(stateId)?.["health.universalCare"],
          legacyUninsuredRatePct:
            lookups.stateMetricsByState?.get(stateId)?.healthcare?.uninsuredRate?.value,
        });
        return {
          stateId,
          countryId,
          population,
          uninsuredRatePct,
          stateHealthcareAnnualAnchor: rawStateHealth > 0 ? rawStateHealth / rate : 0,
        };
      });

    const healthcare = computeHealthcareCoverageDemand({
      federalBudgets,
      states: healthcareStates,
      turnsPerYear: TURNS_PER_YEAR,
      share: stateBudgetShare,
    });
    for (const [k, v] of healthcare.privateAccessFactorByState) {
      privateHealthcareAccessByState.set(k, v);
    }
    for (const [countryId, lines] of healthcare.publicLinesByCountry) {
      healthcarePublicLinesByCountry.set(
        countryId,
        lines.map((l) => ({
          ...l,
          ...(l.stateId
            ? {}
            : l.book.startsWith("state:")
              ? { stateId: l.book.slice("state:".length) }
              : {}),
          book: shadowBook(l.book, l.commodity, countryId),
        }))
      );
    }

    // 3. State-level welfare & direct-payment transfers directly to each state's own household wallet.
    const stateWelfareAnnualAnchorByState = new Map<string, number>();
    for (const [stateId, localAnnual] of lookups.stateWelfareSpendingByState ?? []) {
      const countryId = stateById.get(stateId)?.countryId ?? lookups.stateCountryMap?.get(stateId);
      if (!countryId || !(localAnnual > 0)) continue;
      const rate = fxRateForCountry(lookups, countryId);
      stateWelfareAnnualAnchorByState.set(stateId, localAnnual / rate);
    }
    stateWelfareTransfers = stateWelfareTransferFunding({
      wallets: [...input.householdWallets.values()],
      stateWelfareAnnualAnchorByState,
      plantShareByCountry: macroResult.effectiveShareByCountry,
      turnsPerYear: TURNS_PER_YEAR,
      share: stateBudgetShare,
    });
  }

  const stateWelfareByWallet = new Map<string, number>();
  for (const row of stateWelfareTransfers) {
    stateWelfareByWallet.set(
      row.walletId,
      (stateWelfareByWallet.get(row.walletId) ?? 0) + row.amount
    );
  }

  // 4. Native tiered / bank-deposit household overlay (when not deferred by caller).
  const tiered =
    !input.skipTieredPlanning &&
    (bankDepositsOn || incomeTiersOn) &&
    input.referencePrice &&
    input.walletCashByWallet
      ? buildTieredHouseholdOverlay({
          lookups,
          householdWallets: input.householdWallets,
          preWageCashByWallet: new Map(
            [...input.householdWallets.values()].map((w) => [
              w.accountId,
              (input.walletCashByWallet?.get(w.accountId) ?? 0) +
                (input.federalTransferByWallet?.get(w.accountId) ?? 0) +
                (stateWelfareByWallet.get(w.accountId) ?? 0) +
                (floatPoolAnchorByWallet.get(w.accountId) ?? 0),
            ])
          ),
          wageIncomeByWallet: input.wageIncomeByWallet,
          welfareIncomeByWallet: new Map(
            [...input.householdWallets.values()].map((w) => [
              w.accountId,
              (input.federalTransferByWallet?.get(w.accountId) ?? 0) +
                (stateWelfareByWallet.get(w.accountId) ?? 0),
            ])
          ),
          capitalIncomeByWallet: floatPoolAnchorByWallet,
          privateHealthcareAccessByState,
          priorHouseholdBankDepositByState: input.priorHouseholdBankDepositByState,
          centralBankExternalBroadMoneyByCountry: input.centralBankExternalBroadMoneyByCountry,
          referencePrice: input.referencePrice,
          basket:
            input.basket ??
            (consumerShare > 0 ? CONSUMER_ECONOMY_BASKET : HOUSEHOLD_CONSUMER_BASKET),
          priceHeadroom: input.priceHeadroom,
          useDemandCurve: input.useDemandCurve,
          incomeIndexByState: input.incomeIndexByState,
          tagCountry: input.tagCountry,
          enableIncomeTiers: incomeTiersOn,
          enableBankDeposits: bankDepositsOn,
          wholeUnits: input.wholeUnits,
        })
      : {
          tieredHouseholdSpecs: [] as HouseholdSpec[],
          tieredHouseholdPlans: [] as TieredHouseholdPlanResult[],
          householdBankTransfers: [] as HouseholdBankTransferRow[],
          householdBankDepositsAnchor: 0,
          householdBankWithdrawalsAnchor: 0,
          nextHouseholdBankDepositByState: { ...(input.priorHouseholdBankDepositByState ?? {}) },
        };

  // 5. Optional residual external national consumer orders (`wide:<country>`, off by default).
  const externalConsumerOrders =
    externalConsumerOn && input.wideEconomyAccountId && input.referencePrice
      ? buildExternalConsumerMarketOrders({
          scalesByCountry: macroResult.byCountry,
          states: stateEntriesForOrders,
          accountId: input.wideEconomyAccountId,
          referencePrice: input.referencePrice,
          isStateScoped: isStateScopedCommodity,
          mapBook: shadowBook,
          privateHealthcareAccessByState,
        })
      : [];

  return {
    floatPoolTransfers,
    floatPoolHouseholdIncomeAnchor,
    floatPoolAnchorByWallet,
    nextEquityDividendsInByCurrency,
    nextBondCouponsInByCurrency,
    externalConsumerOrders,
    stateWelfareTransfers,
    tieredHouseholdSpecs: tiered.tieredHouseholdSpecs,
    tieredHouseholdPlans: tiered.tieredHouseholdPlans,
    householdBankTransfers: tiered.householdBankTransfers,
    householdBankDepositsAnchor: tiered.householdBankDepositsAnchor,
    householdBankWithdrawalsAnchor: tiered.householdBankWithdrawalsAnchor,
    nextHouseholdBankDepositByState: tiered.nextHouseholdBankDepositByState,
    effectiveShareByCountry: macroResult.effectiveShareByCountry,
    macroIncomeByState: macroResult.macroIncomeByState,
    privateHealthcareAccessByState,
    healthcarePublicLinesByCountry,
  };
}

/**
 * Merges extra purchase lines (e.g., federal+state healthcare coverage) into a
 * country's public-buyer lines, combining any matching commodity|book pairs.
 */
export function mergePublicFundingLines<
  T extends { countryId: string; fundingLocal: number; lines: PublicPurchaseLine[] },
>(funding: readonly T[], extraByCountry: ReadonlyMap<string, readonly PublicPurchaseLine[]>): T[] {
  if (extraByCountry.size === 0) return [...funding];
  return funding.map((entry) => {
    const extras = extraByCountry.get(entry.countryId);
    if (!extras || extras.length === 0) return entry;
    const merged: PublicPurchaseLine[] = entry.lines.map((l) => ({ ...l }));
    const byKey = new Map(merged.map((l) => [carryLineKey(l.commodity, l.book, l.stateId), l]));
    for (const extra of extras) {
      if (!(extra.amountLocal > 0)) continue;
      const key = carryLineKey(extra.commodity, extra.book, extra.stateId);
      const existing = byKey.get(key);
      if (existing) {
        existing.amountLocal += extra.amountLocal;
      } else {
        const line = { ...extra };
        byKey.set(key, line);
        merged.push(line);
      }
    }
    return {
      ...entry,
      lines: merged,
      fundingLocal: merged.reduce((sum, l) => sum + l.amountLocal, 0),
    };
  });
}

/**
 * Computes native `HouseholdSpec` demand (preserving live demand curves, store
 * routing, PRICE_HEADROOM, and climate energy) plus guarded household <-> bank
 * deposit transfers anchored to each country's own canonical neutral rate.
 */
export function buildTieredHouseholdOverlay(input: {
  lookups: CorporationLookups;
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  /** Cash already sitting in each household wallet BEFORE this turn's payroll credits arrive. */
  preWageCashByWallet: ReadonlyMap<string, number>;
  wageIncomeByWallet?: ReadonlyMap<string, number>;
  welfareIncomeByWallet?: ReadonlyMap<string, number>;
  capitalIncomeByWallet?: ReadonlyMap<string, number>;
  privateHealthcareAccessByState?: ReadonlyMap<string, number>;
  mobilityWeightsByState?: ReadonlyMap<string, MobilityHouseholdWeights>;
  priorHouseholdBankDepositByState?: Readonly<Record<string, number>>;
  centralBankExternalBroadMoneyByCountry?: ReadonlyMap<string, number>;
  referencePrice: (commodity: CommodityType, stateId: string) => number | null;
  basket?: Readonly<Partial<Record<CommodityType, number>>>;
  priceHeadroom?: number;
  useDemandCurve?: boolean;
  incomeIndexByState?: ReadonlyMap<string, number>;
  tagCountry?: (countryId: string | undefined) => { countryId?: string };
  enableIncomeTiers?: boolean;
  enableBankDeposits?: boolean;
  wholeUnits?: boolean;
  minWageRatioByCountry?: ReadonlyMap<string, number>;
}): {
  tieredHouseholdSpecs: HouseholdSpec[];
  tieredHouseholdPlans: TieredHouseholdPlanResult[];
  householdBankTransfers: HouseholdBankTransferRow[];
  householdBankDepositsAnchor: number;
  householdBankWithdrawalsAnchor: number;
  nextHouseholdBankDepositByState: Record<string, number>;
} {
  const { lookups } = input;
  const enableIncomeTiers = input.enableIncomeTiers !== false;
  const enableBankDeposits = input.enableBankDeposits !== false;
  const basket = input.basket ?? HOUSEHOLD_CONSUMER_BASKET;
  const inflByCountry = inflationByCountry(lookups);
  const expInflByCountry = expectedInflationByCountry(lookups);
  const consumerExpectationsEnabled = lookups.consumerInflationExpectationsEnabled === true;
  const legacyUninsuredByState = new Map<string, number | undefined>();
  for (const w of input.householdWallets.values()) {
    legacyUninsuredByState.set(
      w.stateId,
      lookups.stateMetricsByState?.get(w.stateId)?.healthcare?.uninsuredRate?.value
    );
  }
  const workingDemandMultByState = buildWorkingHouseholdDemandMultiplierByState({
    states: [...input.householdWallets.values()],
    minWageRatioByCountry: input.minWageRatioByCountry,
    minWageRatioByState: lookups.minWageRatioByState,
    lawLeversByCountry: lookups.lawLeversByCountry,
    lawLeversByState: lookups.lawLeversByState,
    resetSignalsByState: lookups.resetMetricConsumerSignalsByState,
    politicalBoardByState: lookups.politicalBoardByState,
    legacyUninsuredByState,
  });
  const tieredHouseholdSpecs: HouseholdSpec[] = [];
  const tieredHouseholdPlans: TieredHouseholdPlanResult[] = [];
  const householdBankTransfers: HouseholdBankTransferRow[] = [];
  let householdBankDepositsAnchor = 0;
  let householdBankWithdrawalsAnchor = 0;
  const nextHouseholdBankDepositByState: Record<string, number> = {
    ...(input.priorHouseholdBankDepositByState ?? {}),
  };

  for (const w of [...input.householdWallets.values()].sort((a, b) =>
    a.accountId < b.accountId ? -1 : 1
  )) {
    const ccy = currencyCodeForCountry(lookups, w.countryId);
    const preWageCash = Math.max(0, input.preWageCashByWallet.get(w.accountId) ?? 0);
    const wages = Math.max(0, input.wageIncomeByWallet?.get(w.accountId) ?? 0);
    const welfare = Math.max(0, input.welfareIncomeByWallet?.get(w.accountId) ?? 0);
    const capIncome = Math.max(0, input.capitalIncomeByWallet?.get(w.accountId) ?? 0);
    const openCash = preWageCash + wages;

    const storedBank = Math.max(0, input.priorHouseholdBankDepositByState?.[w.stateId] ?? 0);
    const cbPoolCap = input.centralBankExternalBroadMoneyByCountry?.get(w.countryId);
    const availBank =
      typeof cbPoolCap === "number" && Number.isFinite(cbPoolCap)
        ? Math.min(storedBank, Math.max(0, cbPoolCap))
        : storedBank;
    const primeRate = lookups.primeRateByCountry?.get(w.countryId);
    const povertyRatePct = lookups.stateMetricsByState?.get(w.stateId)?.economic?.povertyRate
      ?.value;
    const incomeShares = lookups.stateIncomeSharesByState?.get(w.stateId);
    const hcAccess = input.privateHealthcareAccessByState?.get(w.stateId) ?? 1;
    const energyDemand = lookups.climateEnergyDemandByState?.get(w.stateId) ?? 1;
    const tagged = input.tagCountry?.(w.countryId);

    const plan = planTieredHouseholdDemand({
      accountId: w.accountId,
      stateId: w.stateId,
      countryId: w.countryId,
      walletCashAnchor: openCash,
      wageIncomeAnchor: wages,
      welfareIncomeAnchor: welfare,
      capitalIncomeAnchor: capIncome,
      bankDepositBalanceAnchor: availBank,
      primeRatePct: typeof primeRate === "number" ? primeRate : NaN,
      eraYear: lookups.eraYear,
      currentInflationPct: inflByCountry.get(w.countryId),
      consumerExpectationsEnabled,
      expectedInflationPct: expInflByCountry.get(w.countryId) ?? inflByCountry.get(w.countryId),
      incomePopulationShares: incomeShares,
      povertyRatePct,
      privateHealthcareAccess: hcAccess,
      climateEnergyDemand: energyDemand,
      mobilityWeights: input.mobilityWeightsByState?.get(w.stateId),
      demandCurveIncomeIndex: input.incomeIndexByState?.get(w.stateId),
      workingHouseholdDemandMultiplier: workingDemandMultByState.get(w.stateId),
      useDemandCurve: input.useDemandCurve,
      priceHeadroom: input.priceHeadroom ?? DEFAULT_HOUSEHOLD_PRICE_HEADROOM,
      wholeUnits: input.wholeUnits,
      enableIncomeTiers,
      enableBankDeposits,
      basket,
      marketUnitPrice: (c) => input.referencePrice(c, w.stateId),
      bookForCommodity: (c) =>
        isStateScopedCommodity(c)
          ? shadowBook(`state:${w.stateId}`, c, w.countryId)
          : shadowBook("world", c, w.countryId),
      tagCountryId: tagged?.countryId,
    });
    tieredHouseholdPlans.push(plan);
    tieredHouseholdSpecs.push(plan.householdSpec);

    if (enableBankDeposits) {
      // Cap positive deposits to pre-wage cash so Mongo guarded debits never overdraw before payroll lands.
      const safeDepositAnchor =
        plan.netBankDepositTransferAnchor > 0
          ? Math.min(plan.netBankDepositTransferAnchor, preWageCash)
          : Math.max(plan.netBankDepositTransferAnchor, -availBank);

      if (Math.abs(safeDepositAnchor) >= 0.01) {
        householdBankTransfers.push({
          walletId: w.accountId,
          stateId: w.stateId,
          countryId: w.countryId,
          currencyCode: ccy,
          netDepositAnchor: safeDepositAnchor,
        });
        if (safeDepositAnchor > 0) householdBankDepositsAnchor += safeDepositAnchor;
        else householdBankWithdrawalsAnchor += -safeDepositAnchor;
      }
      nextHouseholdBankDepositByState[w.stateId] = Math.max(0, storedBank + safeDepositAnchor);
    }
  }

  return {
    tieredHouseholdSpecs,
    tieredHouseholdPlans,
    householdBankTransfers,
    householdBankDepositsAnchor,
    householdBankWithdrawalsAnchor,
    nextHouseholdBankDepositByState,
  };
}
