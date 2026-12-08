/**
 * Bond market pool: the cash side of `Bond.publicFloat`.
 *
 * Every float trade would otherwise mint or burn money: buying destroyed the
 * buyer's cash, selling created proceeds from nothing, and float coupons
 * vanished. The pool is the counterparty: one document per currency, real
 * cash, credited by purchases and issuer coupon/maturity payments on its
 * holdings, debited by sales and primary-market underwriting.
 *
 * All helpers here take LOCAL amounts in the bond's own currency. Callers
 * holding anchor values must convert first.
 */

import type { ClientSession, Db, Filter, UpdateFilter } from "mongodb";
import { SETTLED_KEYS_CAP, SETTLED_KEYS_FIELD } from "@/lib/banking/moneyMove";
import type { Bond } from "@/lib/db/types/bond";
import type { BondMarketPool, BondMarketPoolFlowKind } from "@/lib/db/types/bondMarketPool";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { witnessBondPoolCash, type BondPoolLedgerContext } from "./marketPoolLedger";
import { quoteBondPrices, type BondPoolQuote } from "@/lib/bonds/marketPoolQuotes";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";

/** Share of a currency's broad money (M2) the pool is seeded with and steered toward. */
export const BOND_POOL_M2_SHARE = 0.05;

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The currency a bond's units, coupons and float trade in. */
export function bondPoolCurrency(bond: Pick<Bond, "currencyCode" | "countryId">): CurrencyCode {
  return (bond.currencyCode ??
    (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
      ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
      : "USD")) as CurrencyCode;
}

export async function readBondPoolCash(db: Db, currency: CurrencyCode): Promise<number> {
  const pool = await bondMarketPoolsCollection<BondMarketPool>(db).findOne(
    { _id: currency },
    { projection: { cashLocal: 1 } }
  );
  const cash = pool?.cashLocal;
  return Number.isFinite(cash) && cash! > 0 ? cash! : 0;
}

/**
 * Add cash to a pool. Upserts so a currency that has never traded gets a pool
 * the first time money flows into it; `targetCashLocal` starts at zero in that
 * case and the turn engine sizes it later.
 */
export async function creditBondPool(
  db: Db,
  currency: CurrencyCode,
  amountLocal: number,
  kind: BondMarketPoolFlowKind,
  now: Date = new Date(),
  options?: {
    session?: ClientSession;
    ledgerContext?: BondPoolLedgerContext | null;
    exactAmount?: boolean;
  }
): Promise<void> {
  const amount = options?.exactAmount ? amountLocal : roundCents(amountLocal);
  if (!Number.isFinite(amount) || amount <= 0) return;
  await bondMarketPoolsCollection<BondMarketPool>(db).updateOne(
    { _id: currency },
    {
      $inc: { cashLocal: amount, [`lifetime.${kind}`]: amount },
      $set: { updatedAt: now },
      $setOnInsert: { targetCashLocal: 0, createdAt: now },
    },
    { upsert: true, ...(options?.session ? { session: options.session } : {}) }
  );
  await witnessBondPoolCash(db, currency, amount, kind, now, options);
}

/**
 * Take cash out of a pool only if it is there. Returns `ok: false` when the
 * pool cannot cover the amount; nothing is written in that case. This is the
 * single place secondary liquidity becomes finite.
 */
export async function debitBondPoolGated(
  db: Db,
  currency: CurrencyCode,
  amountLocal: number,
  kind: BondMarketPoolFlowKind,
  now: Date = new Date(),
  options?: {
    session?: ClientSession;
    stamp?: string;
    ledgerContext?: BondPoolLedgerContext | null;
  }
): Promise<{ ok: true; cashAfter: number } | { ok: false }> {
  const amount = roundCents(amountLocal);
  if (!Number.isFinite(amount) || amount < 0) return { ok: false };
  if (amount === 0) return { ok: true, cashAfter: await readBondPoolCash(db, currency) };
  const stamp = options?.stamp;
  const result = await bondMarketPoolsCollection<BondMarketPool>(db).findOneAndUpdate(
    {
      _id: currency,
      cashLocal: { $gte: amount },
      // A stamped debit that already landed does not match, so a resumed or
      // racing write of the same sale moves nothing twice. Same convention as
      // the banking moneyMove leg stamps.
      ...(stamp ? { [SETTLED_KEYS_FIELD]: { $ne: stamp } } : {}),
    } as Filter<BondMarketPool>,
    {
      $inc: { cashLocal: -amount, [`lifetime.${kind}`]: amount },
      $set: { updatedAt: now },
      ...(stamp
        ? { $push: { [SETTLED_KEYS_FIELD]: { $each: [stamp], $slice: -SETTLED_KEYS_CAP } } }
        : {}),
    } as unknown as UpdateFilter<BondMarketPool>,
    {
      returnDocument: "after",
      projection: { cashLocal: 1 },
      ...(options?.session ? { session: options.session } : {}),
    }
  );
  if (!result) return { ok: false };
  await witnessBondPoolCash(db, currency, -amount, kind, now, options);
  return { ok: true, cashAfter: result.cashLocal };
}

/**
 * Reverse a gated debit whose follow-up write failed. Puts the cash back and
 * unwinds the lifetime counter so the flow never happened as far as the audit
 * is concerned.
 */
export async function refundBondPoolDebit(
  db: Db,
  currency: CurrencyCode,
  amountLocal: number,
  kind: BondMarketPoolFlowKind,
  now: Date = new Date(),
  options?: { stamp?: string; ledgerContext?: BondPoolLedgerContext | null }
): Promise<void> {
  const amount = roundCents(amountLocal);
  if (!Number.isFinite(amount) || amount <= 0) return;
  const result = await bondMarketPoolsCollection<BondMarketPool>(db).updateOne(
    {
      _id: currency,
      ...(options?.stamp ? { [SETTLED_KEYS_FIELD]: options.stamp } : {}),
    } as Filter<BondMarketPool>,
    {
      $inc: { cashLocal: amount, [`lifetime.${kind}`]: -amount },
      $set: { updatedAt: now },
      ...(options?.stamp ? { $pull: { [SETTLED_KEYS_FIELD]: options.stamp } } : {}),
    } as unknown as UpdateFilter<BondMarketPool>
  );
  if (result.modifiedCount > 0) await witnessBondPoolCash(db, currency, amount, kind, now, options);
}

/**
 * Pay as much of `amountLocal` as the pool can afford, atomically. Used where
 * the pool is taking units it did not ask for (a liquidated estate's bond
 * holdings) and a refusal is not an option: the estate gets what the market
 * can pay and the rest is a loss to the estate, not minted.
 */
export async function debitBondPoolUpTo(
  db: Db,
  currency: CurrencyCode,
  amountLocal: number,
  kind: BondMarketPoolFlowKind,
  now: Date = new Date()
): Promise<number> {
  const wanted = roundCents(amountLocal);
  if (!Number.isFinite(wanted) || wanted <= 0) return 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cash = await readBondPoolCash(db, currency);
    const amount = roundCents(Math.min(wanted, cash));
    if (amount <= 0) return 0;
    const debit = await debitBondPoolGated(db, currency, amount, kind, now);
    if (debit.ok) return amount;
  }
  return 0;
}

/**
 * How many of `requestedUnits` the pool can buy at `pricePerUnitLocal` with
 * `cashLocal` on hand. Whole units only.
 */
export function bondPoolFillableUnits(
  cashLocal: number,
  pricePerUnitLocal: number,
  requestedUnits: number
): number {
  if (!(pricePerUnitLocal > 0) || !(requestedUnits > 0)) return 0;
  const cash = Number.isFinite(cashLocal) && cashLocal > 0 ? cashLocal : 0;
  return Math.max(0, Math.min(Math.floor(requestedUnits), Math.floor(cash / pricePerUnitLocal)));
}

/** Player-facing refusal when the pool cannot take a sale in full. */
export function bondPoolDepthMessage(fillableUnits: number, currency: CurrencyCode): string {
  if (fillableUnits <= 0) {
    return `The ${currency} bond market has no cash to buy right now. Try again after the next turn, when coupon income has replenished it.`;
  }
  return `The ${currency} bond market can only absorb ${fillableUnits.toLocaleString("en-US")} units at this price right now. Sell that many, or wait for the next turn.`;
}

export interface LoadedBondQuote extends BondPoolQuote {
  currency: CurrencyCode;
  poolCashLocal: number;
  targetCashLocal: number;
  appetite: number | undefined;
  /** LOCAL price of one unit at the pool's bid / ask. */
  bidPerUnit: number;
  askPerUnit: number;
  /** Whole units the pool can buy at its bid with the cash it has now. */
  depthUnitsAtBid: number;
}

/**
 * The pool's live quote for a bond: mid from `marketPrice`, bid and ask from
 * the pool's cash position and (for sovereigns) its appetite for the issuer.
 * One read of the pool document; a missing pool quotes as empty (zero cash,
 * neutral appetite), so the depth is zero and the spread is the base spread.
 */
/**
 * Every bond pool keyed by currency, for a pass that quotes many bonds. The
 * caller advances a pool's `cashLocal` as it credits or debits it (see
 * `advanceBondPoolSnapshot`) so later quotes in the pass see the same cash
 * skew a per-bond read would.
 */
export async function loadBondPoolsByCurrency(db: Db): Promise<Map<CurrencyCode, BondMarketPool>> {
  const pools = await bondMarketPoolsCollection<BondMarketPool>(db).find({}).toArray();
  return new Map(pools.map((pool) => [pool._id as CurrencyCode, pool]));
}

/** The part of a bond pool required to price and advance a pass-local quote snapshot. */
export type BondPoolQuoteSnapshot = Pick<
  BondMarketPool,
  "cashLocal" | "targetCashLocal" | "appetiteByCountry"
>;

/** Mirror a credit (positive) or debit (negative) onto a preloaded pool snapshot. */
export function advanceBondPoolSnapshot(
  pools: Map<CurrencyCode, BondPoolQuoteSnapshot> | undefined,
  currency: CurrencyCode,
  deltaLocal: number
): void {
  const pool = pools?.get(currency);
  if (!pool) return;
  const delta = roundCents(deltaLocal);
  if (!Number.isFinite(delta) || delta === 0) return;
  pool.cashLocal = (pool.cashLocal ?? 0) + delta;
}

export async function loadBondQuote(
  db: Db,
  bond: Pick<Bond, "currencyCode" | "countryId" | "marketPrice" | "issuerType" | "defaulted">,
  options?: { pools?: ReadonlyMap<CurrencyCode, BondPoolQuoteSnapshot> }
): Promise<LoadedBondQuote> {
  const currency = bondPoolCurrency(bond);
  const pool = options?.pools
    ? (options.pools.get(currency) ?? null)
    : await bondMarketPoolsCollection<BondMarketPool>(db).findOne(
        { _id: currency },
        { projection: { cashLocal: 1, targetCashLocal: 1, appetiteByCountry: 1 } }
      );
  const poolCashLocal =
    Number.isFinite(pool?.cashLocal) && pool!.cashLocal > 0 ? pool!.cashLocal : 0;
  const targetCashLocal =
    Number.isFinite(pool?.targetCashLocal) && pool!.targetCashLocal > 0 ? pool!.targetCashLocal : 0;
  const issuerType = bond.issuerType ?? "corporation";
  const appetite =
    issuerType === "sovereign" && bond.countryId
      ? pool?.appetiteByCountry?.[bond.countryId]
      : undefined;
  const quote = quoteBondPrices({
    marketPrice: bond.marketPrice,
    issuerType,
    cashLocal: poolCashLocal,
    targetCashLocal,
    appetite,
    defaulted: bond.defaulted,
  });
  const bidPerUnit = Math.round(BOND_UNIT_FACE_VALUE * quote.bid * 100) / 100;
  const askPerUnit = Math.round(BOND_UNIT_FACE_VALUE * quote.ask * 100) / 100;
  return {
    ...quote,
    currency,
    poolCashLocal,
    targetCashLocal,
    appetite,
    bidPerUnit,
    askPerUnit,
    depthUnitsAtBid: bidPerUnit > 0 ? Math.floor(poolCashLocal / bidPerUnit) : 0,
  };
}
