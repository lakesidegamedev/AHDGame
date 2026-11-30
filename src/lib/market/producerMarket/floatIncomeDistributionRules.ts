/**
 * Opt-in closed-loop distribution of newly collected public-float capital yield
 * to households (`producerFloatIncomeStage`, default 0):
 * public-float stock dividends (`equityMarketPools`) and corporate/sovereign
 * bond coupons (`bondMarketPools`, sovereign scaled by plant share).
 * Never sweeps macro-sized `targetCashLocal` pool balances into household wallets.
 * Pure: plain data in, guarded transfer plans out.
 */

import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";

/** Pool cash ratio below which part of new yield is retained to rebuild market-maker liquidity. */
export const FLOAT_POOL_FULL_PAYOUT_RATIO = 1.0;
/** Pool cash ratio between half-target and target pays out this share of new yield. */
export const FLOAT_POOL_MID_PAYOUT_SHARE = 0.6;
/** Pool cash ratio below half-target pays out this share of new yield to protect trading depth. */
export const FLOAT_POOL_LOW_PAYOUT_SHARE = 0.25;

export interface EquityPoolYieldInput {
  currencyCode: string;
  /** Current real cash in `equityMarketPools[currencyCode].cashLocal` (local currency). */
  cashLocal: number;
  /** Secondary-market liquidity target `targetCashLocal` (local currency). */
  targetCashLocal: number;
  /** Newly collected public-float corporate dividends since last payout (local currency). */
  newDividendsLocal: number;
  /** Optional safety cap on per-turn payout (local currency) sized to active plant scale. */
  maxPayoutLocal?: number;
}

export interface BondPoolYieldInput {
  currencyCode: string;
  /** Current real cash in `bondMarketPools[currencyCode].cashLocal` (local currency). */
  cashLocal: number;
  /** Secondary-market liquidity target `targetCashLocal` (local currency). */
  targetCashLocal: number;
  /** Newly collected public-float corporate bond coupons since last payout (local currency). */
  newCorporateCouponsLocal: number;
  /** Newly collected public-float government (sovereign) bond coupons since last payout (local currency). */
  newSovereignCouponsLocal: number;
  /**
   * Modeled plant economy's share of national GDP for countries using this
   * currency (0..1). Macro sovereign coupons are scaled by this share so
   * small plant economies are never swamped by national debt service.
   */
  sovereignPlantShare: number;
  /** Optional safety cap on per-turn payout (local currency) sized to active plant scale. */
  maxPayoutLocal?: number;
}

export interface FloatHouseholdRecipient {
  walletId: string;
  stateId: string;
  countryId: string;
  currencyCode: string;
  /** Positive allocation weight (e.g. state macro household income or GDP). */
  weight: number;
}

export interface FloatHouseholdCredit {
  walletId: string;
  stateId: string;
  countryId: string;
  amountLocal: number;
}

export interface FloatPoolHouseholdTransfer {
  poolKind: "equity" | "bond";
  currencyCode: string;
  totalDebitLocal: number;
  /** Breakdown of what drove this real pool-to-household debit (for telemetry/explanation). */
  equityDividendsLocal: number;
  corporateBondCouponsLocal: number;
  sovereignBondCouponsLocal: number;
  excessSweepLocal: number;
  credits: FloatHouseholdCredit[];
}

export interface FloatIncomeDistributionPlan {
  transfers: FloatPoolHouseholdTransfer[];
  totalEquityDividendsLocalByCurrency: Record<string, number>;
  totalCorporateBondCouponsLocalByCurrency: Record<string, number>;
  totalSovereignBondCouponsLocalByCurrency: Record<string, number>;
  totalExcessSweepLocalByCurrency: Record<string, number>;
}

function finitePositive(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;
}

function roundCents(x: number): number {
  return Math.round(x * 100) / 100;
}

function payablePoolDebit(cash: number, limit: number): number {
  const rounded = roundCents(limit);
  const amount = rounded <= limit ? rounded : roundCents(rounded - 0.01);
  if (cashDeltaIsRepresented(cash, -amount)) return amount;

  // A quarter is the smallest cent amount that is also a binary power of two.
  const spacing = 2 ** (Math.floor(Math.log2(cash)) - 52);
  const step = Math.max(0.25, spacing);
  const aligned = Math.floor(limit / step) * step;
  return cashDeltaIsRepresented(cash, -aligned) ? aligned : 0;
}

/** Share of newly collected float yield paid out vs retained for pool liquidity depth. */
export function floatPoolYieldPayoutShare(cashLocal: number, targetCashLocal: number): number {
  const cash = finitePositive(cashLocal);
  const target = finitePositive(targetCashLocal);
  if (!(cash > 0)) return 0;
  if (!(target > 0) || cash >= target * FLOAT_POOL_FULL_PAYOUT_RATIO) return 1;
  if (cash >= target * 0.5) return FLOAT_POOL_MID_PAYOUT_SHARE;
  return FLOAT_POOL_LOW_PAYOUT_SHARE;
}

/**
 * Splits a rounded local currency amount across state household wallets
 * proportionally to `weight`, assigning any rounding penny to the largest
 * weighted recipient so `sum(credits) === totalDebitLocal` exactly.
 */
export function splitLocalAcrossHouseholds(
  totalLocal: number,
  recipients: readonly FloatHouseholdRecipient[]
): FloatHouseholdCredit[] {
  const total = roundCents(finitePositive(totalLocal));
  if (!(total > 0) || recipients.length === 0) return [];
  const totalCents = Math.round(total * 100);
  const sorted = [...recipients]
    .filter((r) => finitePositive(r.weight) > 0)
    .sort((a, b) => (a.walletId < b.walletId ? -1 : a.walletId > b.walletId ? 1 : 0));
  if (sorted.length === 0) return [];
  const weightSum = sorted.reduce((s, r) => s + r.weight, 0);
  if (!(weightSum > 0)) return [];

  const credits: FloatHouseholdCredit[] = [];
  let allocated = 0;
  let largestIdx = 0;
  let largestWeight = -1;
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]!;
    const amt = Math.floor(totalCents * (r.weight / weightSum)) / 100;
    credits.push({
      walletId: r.walletId,
      stateId: r.stateId,
      countryId: r.countryId,
      amountLocal: amt,
    });
    allocated = roundCents(allocated + amt);
    if (r.weight > largestWeight) {
      largestWeight = r.weight;
      largestIdx = i;
    }
  }
  const diff = roundCents(total - allocated);
  if (diff !== 0) {
    credits[largestIdx]!.amountLocal = roundCents(
      Math.max(0, credits[largestIdx]!.amountLocal + diff)
    );
  }
  return credits.filter((c) => c.amountLocal > 0);
}

/**
 * Computes real, cash-guarded pool-to-household transfers for both equity float
 * dividends and corporate/government bond float coupons.
 */
export function planFloatIncomeToHouseholds(input: {
  equityPools: readonly EquityPoolYieldInput[];
  bondPools: readonly BondPoolYieldInput[];
  recipients: readonly FloatHouseholdRecipient[];
  /** Share of consumer-economy rules active (0..1); defaults to 1. */
  share?: number;
}): FloatIncomeDistributionPlan {
  const share = Math.min(
    1,
    Math.max(0, Number.isFinite(input.share ?? 1) ? (input.share ?? 1) : 1)
  );
  const transfers: FloatPoolHouseholdTransfer[] = [];
  const totalEquityDividendsLocalByCurrency: Record<string, number> = {};
  const totalCorporateBondCouponsLocalByCurrency: Record<string, number> = {};
  const totalSovereignBondCouponsLocalByCurrency: Record<string, number> = {};
  const totalExcessSweepLocalByCurrency: Record<string, number> = {};

  if (!(share > 0)) {
    return {
      transfers,
      totalEquityDividendsLocalByCurrency,
      totalCorporateBondCouponsLocalByCurrency,
      totalSovereignBondCouponsLocalByCurrency,
      totalExcessSweepLocalByCurrency,
    };
  }

  const recipientsByCurrency = new Map<string, FloatHouseholdRecipient[]>();
  for (const r of input.recipients) {
    if (!r.currencyCode || !(finitePositive(r.weight) > 0)) continue;
    const list = recipientsByCurrency.get(r.currencyCode) ?? [];
    list.push(r);
    recipientsByCurrency.set(r.currencyCode, list);
  }

  // 1. Equity public-float dividends (newly received yield only; never sweeps macro targetCashLocal).
  for (const pool of [...input.equityPools].sort((a, b) =>
    a.currencyCode < b.currencyCode ? -1 : a.currencyCode > b.currencyCode ? 1 : 0
  )) {
    const targets = recipientsByCurrency.get(pool.currencyCode);
    if (!targets || targets.length === 0) continue;
    const cash = finitePositive(pool.cashLocal);
    if (!(cash > 0)) continue;
    const target = finitePositive(pool.targetCashLocal);
    const payoutRatio = floatPoolYieldPayoutShare(cash, target);

    const rawDiv = finitePositive(pool.newDividendsLocal) * payoutRatio * share;
    const cap =
      typeof pool.maxPayoutLocal === "number" && Number.isFinite(pool.maxPayoutLocal)
        ? Math.max(0, pool.maxPayoutLocal)
        : Infinity;
    const total = payablePoolDebit(cash, Math.min(cash, cap, rawDiv));
    if (!(total > 0)) continue;

    const credits = splitLocalAcrossHouseholds(total, targets);
    const actualTotal = roundCents(credits.reduce((s, c) => s + c.amountLocal, 0));
    if (!(actualTotal > 0)) continue;

    transfers.push({
      poolKind: "equity",
      currencyCode: pool.currencyCode,
      totalDebitLocal: actualTotal,
      equityDividendsLocal: actualTotal,
      corporateBondCouponsLocal: 0,
      sovereignBondCouponsLocal: 0,
      excessSweepLocal: 0,
      credits,
    });
    totalEquityDividendsLocalByCurrency[pool.currencyCode] = roundCents(
      (totalEquityDividendsLocalByCurrency[pool.currencyCode] ?? 0) + actualTotal
    );
  }

  // 2. Corporate + plant-share-scaled sovereign bond coupons (newly received yield only).
  for (const pool of [...input.bondPools].sort((a, b) =>
    a.currencyCode < b.currencyCode ? -1 : a.currencyCode > b.currencyCode ? 1 : 0
  )) {
    const targets = recipientsByCurrency.get(pool.currencyCode);
    if (!targets || targets.length === 0) continue;
    const cash = finitePositive(pool.cashLocal);
    if (!(cash > 0)) continue;
    const target = finitePositive(pool.targetCashLocal);
    const payoutRatio = floatPoolYieldPayoutShare(cash, target);
    const sovShare = Math.min(1, Math.max(0, finitePositive(pool.sovereignPlantShare)));

    const rawCorpCoupon = finitePositive(pool.newCorporateCouponsLocal) * payoutRatio * share;
    const rawSovCoupon =
      finitePositive(pool.newSovereignCouponsLocal) * sovShare * payoutRatio * share;
    const cap =
      typeof pool.maxPayoutLocal === "number" && Number.isFinite(pool.maxPayoutLocal)
        ? Math.max(0, pool.maxPayoutLocal)
        : Infinity;
    const rawSum = rawCorpCoupon + rawSovCoupon;
    const total = payablePoolDebit(cash, Math.min(cash, cap, rawSum));
    if (!(total > 0)) continue;

    const scale = rawSum > 0 ? total / rawSum : 0;
    const corpPart = roundCents(rawCorpCoupon * scale);
    const sovPart = roundCents(Math.max(0, total - corpPart));
    const credits = splitLocalAcrossHouseholds(total, targets);
    const actualTotal = roundCents(credits.reduce((s, c) => s + c.amountLocal, 0));
    if (!(actualTotal > 0)) continue;

    transfers.push({
      poolKind: "bond",
      currencyCode: pool.currencyCode,
      totalDebitLocal: actualTotal,
      equityDividendsLocal: 0,
      corporateBondCouponsLocal: corpPart,
      sovereignBondCouponsLocal: sovPart,
      excessSweepLocal: 0,
      credits,
    });
    if (corpPart > 0) {
      totalCorporateBondCouponsLocalByCurrency[pool.currencyCode] = roundCents(
        (totalCorporateBondCouponsLocalByCurrency[pool.currencyCode] ?? 0) + corpPart
      );
    }
    if (sovPart > 0) {
      totalSovereignBondCouponsLocalByCurrency[pool.currencyCode] = roundCents(
        (totalSovereignBondCouponsLocalByCurrency[pool.currencyCode] ?? 0) + sovPart
      );
    }
  }

  return {
    transfers,
    totalEquityDividendsLocalByCurrency,
    totalCorporateBondCouponsLocalByCurrency,
    totalSovereignBondCouponsLocalByCurrency,
    totalExcessSweepLocalByCurrency,
  };
}
