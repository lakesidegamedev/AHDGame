import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { afterCommit } from "@/lib/db/sessionDb";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { getCurrentTurn } from "@/lib/currentTurn";
/**
 * The trade's equity pool, read once. It prices the quote and answers pool
 * existence for the settlement legs, which would otherwise each read the same
 * document again (a sell read it three times, a buy twice). No pool write
 * happens between those uses, and pools are never deleted.
 */
async function loadTradePool(
  db: Db,
  corp: Parameters<typeof equityPoolCurrency>[0]
): Promise<Map<CurrencyCode, EquityMarketPool>> {
  const currency = equityPoolCurrency(corp);
  const pool = await readEquityPool(db, currency);
  return new Map(pool ? [[currency, pool]] : []);
}

/**
 * NPP stock-buy command core (V3 full-agency finance).
 *
 * Lets an autonomous NPP buy individual shares from a corporation's public
 * float, mirroring the player buy path's money math (cost = shares ×
 * execution price, via the same `resolveShareExecutionPrice`/order-flow
 * eligibility rules) and crediting the position through the shareholder
 * ops' `nppId` holder variant.
 *
 * Scope constraint: NPPs only buy shares of corporations whose liquid
 * currency is their OWN home currency, so there's no FX leg — same
 * simplification `nppBuyBond` uses for bonds. The full player buy route
 * (811 lines) also handles buy-as-corporation, imperial characters,
 * explicit pay-currency conversion, hostile-takeover notifications, and
 * FX spread routing to central banks — none of that applies to an NPP
 * spending its own home-currency funds on a home-currency corp.
 *
 * Atomicity: deduct funds first (guarded findOneAndUpdate), then credit
 * shares with a guarded publicFloat check. If the float was taken between
 * the read and the credit, funds are refunded — no partial state. Calls
 * the same treasury-backed `applyFloatBuyCredit` the player path uses so
 * the purchase conserves money instead of the payment vanishing.
 */

import type { Db, Filter, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { NPP } from "@/lib/db/types/npp";
import { creditSharesToNpp, debitSharesFromNpp } from "@/lib/corporations/shareholderOps";
import { isOrderFlowPriceEligible } from "@/lib/corporations/marketExecution";
import { equityPoolCurrency, loadEquityQuote, readEquityPool } from "@/lib/equities/marketPool";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { EquityMarketPool } from "@/lib/db/types/equityMarketPool";
import {
  applyFloatBuyCredit,
  onFloatSellCommitted,
  reverseFloatSellDebit,
  settleFloatSellDebit,
} from "@/lib/corporations/shareEscrowSettlement";
import { COUNTRY_CURRENCY_MAP, getSeedCurrencyCode } from "@/lib/constants/currencies";
import { nppHomeFxRate, localToAnchor } from "./nppEconomicAccount";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { witnessNppShareCash } from "./shareCashLedger";

export type NppShareBuyResult =
  | {
      ok: true;
      corporationId: string;
      shares: number;
      cost: number;
      costAnchor: number;
      investmentCashAnchor: number;
    }
  | { ok: false; reason: string };

export type NppShareBuySnapshot = Pick<
  Corporation,
  | "_id"
  | "countryId"
  | "isPrivate"
  | "isNationalized"
  | "countryOwnerId"
  | "liquidCurrencyCode"
  | "sharePrice"
  | "fundamentalSharePrice"
  | "totalShares"
  | "publicFloat"
  | "shareBuybackMode"
>;

async function buySharesInTransaction(
  db: Db,
  npp: Pick<NPP, "_id" | "countryId">,
  corporationId: ObjectId,
  shares: number,
  /** Pre-loaded home FX rate (local per ₳); loaded on demand when omitted. */
  homeRate?: number,
  /** Candidate from the turn sweep; the share credit still checks live state. */
  corpSnapshot?: NppShareBuySnapshot,
  preset?: string,
  /**
   * Every equity pool keyed by currency, preloaded once by a sweep that
   * settles many buys in sequence (v6). The settlement keeps each pool's
   * `cashLocal` in step with its own credit, so the next quote sees what a
   * fresh read would, provided nothing else writes that pool meanwhile.
   * Omitted, the pool is read per trade as before.
   */
  pools?: Map<CurrencyCode, EquityMarketPool>
): Promise<NppShareBuyResult> {
  if (!Number.isSafeInteger(shares) || shares <= 0) {
    return { ok: false, reason: "Shares must be a positive integer." };
  }

  const corp =
    corpSnapshot?._id.equals(corporationId) === true
      ? corpSnapshot
      : await corporationsCollection(db).findOne({ _id: corporationId });
  if (!corp) return { ok: false, reason: "Corporation not found." };
  if (corp.isPrivate) return { ok: false, reason: "Corporation is private." };
  if (corp.isNationalized) return { ok: false, reason: "Corporation is nationalized." };
  if (corp.countryOwnerId) {
    return { ok: false, reason: "National corporations are not open for equity investment." };
  }

  const publicFloat = corp.publicFloat ?? 0;
  if (publicFloat < shares) {
    return { ok: false, reason: `Only ${publicFloat} shares available in public float.` };
  }

  const homeCountry = npp.countryId ?? "US";
  const homeCurrency = preset
    ? getSeedCurrencyCode(homeCountry, preset)
    : (COUNTRY_CURRENCY_MAP[homeCountry] ?? "USD");
  const corpCurrency = corp.liquidCurrencyCode ?? "USD";
  if (corpCurrency !== homeCurrency) {
    return { ok: false, reason: "NPPs only buy shares in their home currency." };
  }

  const tradePools = pools ?? (await loadTradePool(db, corp));
  const executionPrice = (await loadEquityQuote(db, corp, { pools: tradePools })).askPriceLocal;
  const orderFlowEligible = isOrderFlowPriceEligible(corp.publicFloat, corp.totalShares);
  const cost = Math.round(shares * executionPrice * 100) / 100;
  // Share price is LOCAL; the economic account is ₳ — convert at the FX boundary.
  const rate = homeRate ?? (await nppHomeFxRate(db, npp.countryId, undefined, preset));
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(cost) || cost <= 0)
    return { ok: false, reason: "Share currency quote is unavailable." };
  const costAnchor = localToAnchor(cost, rate);
  const now = new Date();

  const snapshotGuard: Filter<Corporation> | undefined = corpSnapshot
    ? {
        isPrivate: { $ne: true },
        isNationalized: { $ne: true },
        countryOwnerId: { $exists: false },
        countryId: corp.countryId,
        liquidCurrencyCode:
          corp.liquidCurrencyCode === undefined ? { $exists: false } : corp.liquidCurrencyCode,
        sharePrice: corp.sharePrice,
        fundamentalSharePrice:
          corp.fundamentalSharePrice === undefined
            ? { $exists: false }
            : corp.fundamentalSharePrice,
        totalShares: corp.totalShares,
        publicFloat: corp.publicFloat,
        shareBuybackMode:
          corp.shareBuybackMode === undefined ? { $exists: false } : corp.shareBuybackMode,
      }
    : undefined;

  // Deduct from the personal forex account first (atomic guard), then credit
  // shares. NOT campaign `funds` — equity investing is real-economy.
  const deducted = await nppsCollection(db).findOneAndUpdate(
    { _id: npp._id, nppInvestmentCashAnchor: { $gte: costAnchor } },
    { $inc: { nppInvestmentCashAnchor: -costAnchor }, $set: { updatedAt: now } },
    // Only the balance is read back; an NPP document is ~28 KB.
    { returnDocument: "after", projection: { nppInvestmentCashAnchor: 1 } }
  );
  if (!deducted) {
    return { ok: false, reason: "Insufficient investment capital for share purchase." };
  }

  const credited = await creditSharesToNpp(
    db,
    corporationId,
    npp._id,
    shares,
    executionPrice,
    {
      $inc: {
        publicFloat: -shares,
        ...(orderFlowEligible ? { orderFlowWindowBuyValue: shares * executionPrice } : {}),
      },
      $set: { updatedAt: now },
    },
    { guardFilter: snapshotGuard ?? { publicFloat: { $gte: shares } } }
  );
  if (!credited) {
    // Float was taken between read and credit — refund and bail, no partial state.
    await nppsCollection(db).updateOne(
      { _id: npp._id },
      { $inc: { nppInvestmentCashAnchor: costAnchor }, $set: { updatedAt: new Date() } }
    );
    return { ok: false, reason: "Share float no longer available; purchase refunded." };
  }

  // Treasury-backed market maker: the buyer's payment is injected into the
  // issuer's liquidCapital so a float buy conserves money instead of
  // vanishing, matching the player buy route.
  await applyFloatBuyCredit(db, corp, shares * executionPrice, {
    sharesBought: shares,
    pools: tradePools,
  });

  await witnessNppShareCash(db, npp, -costAnchor, now);

  return {
    ok: true,
    corporationId: corporationId.toString(),
    shares,
    cost,
    costAnchor,
    investmentCashAnchor: deducted.nppInvestmentCashAnchor ?? 0,
  };
}

/**
 * NPP stock-sell command core (V3 full-agency finance). Mirrors
 * `nppBuyShares`'s scope constraints in reverse: home-currency-only (the
 * corp's liquidCurrencyCode must already equal the NPP's home currency, so
 * proceeds need no FX conversion — same simplification as the buy side),
 * NPP-direct only (no corp-sell/imperial-sell paths, no shareOrders
 * reservation tracking since NPPs never place limit orders).
 *
 * Money flow mirrors the player sell route: the issuer settles the buyback
 * from its own treasury (instant mode, capped) or escrow (uncapped) BEFORE
 * shares are debited — if the debit then loses a float race, the issuer
 * settlement is rolled back, so there's never a state where proceeds are
 * paid out without the shares actually leaving the seller's position.
 */
export type NppShareSellResult =
  | {
      ok: true;
      corporationId: string;
      shares: number;
      proceeds: number;
      proceedsAnchor: number;
      investmentCashAnchor: number;
    }
  | { ok: false; reason: string };

export type NppShareSellSnapshot = Pick<
  Corporation,
  | "_id"
  | "countryId"
  | "isPrivate"
  | "isNationalized"
  | "countryOwnerId"
  | "liquidCurrencyCode"
  | "sharePrice"
  | "fundamentalSharePrice"
  | "totalShares"
  | "publicFloat"
  | "shareBuybackMode"
  | "shareholders"
  | "ceoId"
>;

async function sellSharesInTransaction(
  db: Db,
  npp: Pick<NPP, "_id" | "countryId">,
  corporationId: ObjectId,
  shares: number,
  currentTurn: number,
  /** Pre-loaded home FX rate (local per ₳); loaded on demand when omitted. */
  homeRate?: number,
  /** Candidate from the turn sweep; the share debit still checks live state. */
  corpSnapshot?: NppShareSellSnapshot,
  preset?: string
): Promise<NppShareSellResult> {
  if (!Number.isSafeInteger(shares) || shares <= 0) {
    return { ok: false, reason: "Shares must be a positive integer." };
  }

  const corp =
    corpSnapshot?._id.equals(corporationId) === true
      ? corpSnapshot
      : await corporationsCollection(db).findOne({ _id: corporationId });
  if (!corp) return { ok: false, reason: "Corporation not found." };
  if (corp.isPrivate) return { ok: false, reason: "Corporation is private." };
  if (corp.isNationalized) return { ok: false, reason: "Corporation is nationalized." };
  if (corp.countryOwnerId) {
    return { ok: false, reason: "National corporations are not open for equity trading." };
  }

  const homeCountry = npp.countryId ?? "US";
  const homeCurrency = preset
    ? getSeedCurrencyCode(homeCountry, preset)
    : (COUNTRY_CURRENCY_MAP[homeCountry] ?? "USD");
  const corpCurrency = corp.liquidCurrencyCode ?? "USD";
  if (corpCurrency !== homeCurrency) {
    return { ok: false, reason: "NPPs only sell shares in their home currency." };
  }

  const ownedShares =
    corp.shareholders?.find((sh) => sh.nppId?.toString() === npp._id.toString())?.shares ?? 0;
  if (ownedShares < shares) {
    return { ok: false, reason: `Only ${ownedShares} shares owned.` };
  }

  const pools = await loadTradePool(db, corp);
  const marketQuote = await loadEquityQuote(db, corp, { pools });
  const executionPrice = marketQuote.bidPriceLocal;
  if (marketQuote.active && shares > marketQuote.bidDepthShares) {
    return {
      ok: false,
      reason: `The ${marketQuote.currency} equity market can currently absorb ${marketQuote.bidDepthShares.toLocaleString("en-US")} shares.`,
    };
  }
  const orderFlowEligible = isOrderFlowPriceEligible(corp.publicFloat, corp.totalShares);
  const proceeds = Math.round(shares * executionPrice * 100) / 100;
  const rate = homeRate ?? (await nppHomeFxRate(db, npp.countryId, undefined, preset));
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(proceeds) || proceeds <= 0)
    return { ok: false, reason: "Share currency quote is unavailable." };
  const proceedsAnchor = localToAnchor(proceeds, rate);
  const now = new Date();

  const snapshotGuard: Filter<Corporation> | undefined = corpSnapshot
    ? {
        isPrivate: corp.isPrivate === undefined ? { $exists: false } : corp.isPrivate,
        isNationalized:
          corp.isNationalized === undefined ? { $exists: false } : corp.isNationalized,
        countryOwnerId:
          corp.countryOwnerId === undefined ? { $exists: false } : corp.countryOwnerId,
        countryId: corp.countryId,
        liquidCurrencyCode:
          corp.liquidCurrencyCode === undefined ? { $exists: false } : corp.liquidCurrencyCode,
        sharePrice: corp.sharePrice,
        fundamentalSharePrice:
          corp.fundamentalSharePrice === undefined
            ? { $exists: false }
            : corp.fundamentalSharePrice,
        totalShares: corp.totalShares,
        publicFloat: corp.publicFloat,
        shareBuybackMode:
          corp.shareBuybackMode === undefined ? { $exists: false } : corp.shareBuybackMode,
        ceoId: corp.ceoId === undefined ? { $exists: false } : corp.ceoId,
      }
    : undefined;

  // Issuer settles the buyback BEFORE the seller's shares are debited,
  // matching the player sell route's ordering.
  const settled = await settleFloatSellDebit(db, corp, proceeds, { pools });
  if (!settled.ok) {
    return {
      ok: false,
      reason: settled.paced
        ? "The equity market has bought as much of this company as it will this turn."
        : "The equity market does not have enough cash for this sale.",
    };
  }

  const shouldVacateCeo = corp.ceoId?.equals(npp._id) && ownedShares === shares;
  const corpUpdate = shouldVacateCeo
    ? {
        $inc: {
          publicFloat: shares,
          ...(orderFlowEligible ? { orderFlowWindowSellValue: shares * executionPrice } : {}),
        },
        $set: { ceoVacant: true, ceoVacantSinceTurn: currentTurn, updatedAt: now },
        $unset: { ceoId: "" as const },
      }
    : {
        $inc: {
          publicFloat: shares,
          ...(orderFlowEligible ? { orderFlowWindowSellValue: shares * executionPrice } : {}),
        },
        $set: { updatedAt: now },
      };

  const remaining = await debitSharesFromNpp(db, corporationId, npp._id, shares, corpUpdate, {
    requireSufficient: true,
    ...(snapshotGuard ? { guardFilter: snapshotGuard } : {}),
  });
  if (remaining < 0) {
    // Float was taken/shares already sold between read and debit — undo the
    // issuer settlement, no partial state.
    await reverseFloatSellDebit(db, corp, proceeds, { split: settled.split });
    return { ok: false, reason: "Shares no longer available; sale reversed." };
  }

  const credited = await nppsCollection(db).findOneAndUpdate(
    { _id: npp._id },
    { $inc: { nppInvestmentCashAnchor: proceedsAnchor }, $set: { updatedAt: now } },
    // Only the balance is read back; an NPP document is ~28 KB.
    { returnDocument: "after", projection: { nppInvestmentCashAnchor: 1 } }
  );

  if (credited) await witnessNppShareCash(db, npp, proceedsAnchor, now);

  await onFloatSellCommitted(db, corp, proceeds, { pools });

  return {
    ok: true,
    corporationId: corporationId.toString(),
    shares,
    proceeds,
    proceedsAnchor,
    investmentCashAnchor: credited?.nppInvestmentCashAnchor ?? 0,
  };
}

export async function nppBuyShares(
  db: Db,
  npp: Pick<NPP, "_id" | "countryId">,
  corporationId: ObjectId,
  shares: number,
  homeRate?: number,
  corpSnapshot?: NppShareBuySnapshot,
  preset?: string,
  pools?: Map<CurrencyCode, EquityMarketPool>,
  settlementTurn?: number
): Promise<NppShareBuyResult> {
  const turn = settlementTurn ?? (await getCurrentTurn(db));
  return withAtomicResult(db, (tx) =>
    withTurnValueSettlement(
      tx,
      "npp-stock-purchase",
      turn,
      async (inner) => {
        const localPools = pools
          ? new Map([...pools].map(([key, pool]) => [key, { ...pool }]))
          : undefined;
        const opening = new Map(
          [...(localPools ?? [])].map(([key, pool]) => [key, pool.cashLocal ?? 0])
        );
        const result = await buySharesInTransaction(
          inner,
          npp,
          corporationId,
          shares,
          homeRate,
          corpSnapshot,
          preset,
          localPools
        );
        if (result.ok)
          await afterCommit(inner, () => {
            if (corpSnapshot)
              corpSnapshot.publicFloat = (corpSnapshot.publicFloat ?? 0) - result.shares;
            if (pools && localPools)
              for (const [key, pool] of localPools) {
                const original = pools.get(key),
                  delta = (pool.cashLocal ?? 0) - (opening.get(key) ?? 0);
                if (original && delta) original.cashLocal = (original.cashLocal ?? 0) + delta;
              }
          });
        return result;
      },
      { sourceKey: `${turn}:${npp._id}` }
    )
  );
}

export async function nppSellShares(
  db: Db,
  npp: Pick<NPP, "_id" | "countryId">,
  corporationId: ObjectId,
  shares: number,
  currentTurn: number,
  homeRate?: number,
  corpSnapshot?: NppShareSellSnapshot,
  preset?: string
): Promise<NppShareSellResult> {
  return withAtomicResult(db, (tx) =>
    withTurnValueSettlement(
      tx,
      "npp-stock-sale",
      currentTurn,
      async (inner) => {
        const result = await sellSharesInTransaction(
          inner,
          npp,
          corporationId,
          shares,
          currentTurn,
          homeRate,
          corpSnapshot,
          preset
        );
        if (result.ok && corpSnapshot)
          await afterCommit(inner, () => {
            corpSnapshot.publicFloat = (corpSnapshot.publicFloat ?? 0) + result.shares;
            const holding = corpSnapshot.shareholders?.find((holder) =>
              holder.nppId?.equals(npp._id)
            );
            if (holding) holding.shares -= result.shares;
          });
        return result;
      },
      { sourceKey: `${currentTurn}:${npp._id}:${corporationId}` }
    )
  );
}
