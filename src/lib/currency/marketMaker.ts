import { withSessionDb } from "@/lib/db/sessionDb";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
/**
 * Market-maker conversion exchanges balances at live quotes with a spread fee.
 * executeMarketMakerTrade uses fixed, fee-free settlement within the euro area.
 */
import { resolveEuroConversionQuotes, type ConversionQuoteContext } from "./euro/quotes";
import { euroLedgerCrossRate } from "./euro/rules";
import { loadEuroMonetaryUnion } from "./euro/service";
import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { TradeHistoryEntry, TradeSource } from "@/lib/db/types/tradeHistory";
import {
  MARKET_MAKER_SPREAD,
  CURRENCY_ANCHOR_COUNTRY,
  COUNTRY_CURRENCY_MAP,
  SPREAD_FEE_FOREX_REVENUE_RATIO,
  SPREAD_FEE_RESERVE_RATIO,
  clampForexSpreadStrength,
} from "@/lib/constants/currencies";
import { buildPersonalBalanceInc } from "@/lib/currency/characterFunds";
import { calculateSpreadFee, distributeSpreadFee } from "@/lib/currency/spreadFees";
import { playerTradeFeeRate, recentVolumeAnchorOf } from "@/lib/currency/tradeFees";
import { isPlayerTradeSource, loadTraderRecentForexAnchor } from "@/lib/currency/traderForexVolume";
import type { CentralBank } from "@/lib/db/types/centralBank";
import { getBankId } from "@/lib/centralBank/helpers";
import {
  replayMarketMakerReceipt,
  settleMarketMakerReceipt,
  recordMarketMakerRefusal,
} from "./marketMakerReceipt";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { tradeHistoryCollection } from "@/lib/db/repositories/tradeHistory";

interface MarketMakerTradeParams {
  /** Stable accepted income-event identity for garnished residual conversions. */
  commandId?: string;
  characterId: ObjectId;
  countryId: CountryId;
  fromCurrency: CurrencyCode;
  toCurrency: CurrencyCode;
  amount: number; // amount of fromCurrency to spend
  turn: number;
  /** Collection to update — defaults to "characters" */
  collectionName?: "characters" | "imperialCharacters";
  /** Why this trade happened — stamped onto the tradeHistory row. Defaults to "manual". */
  source?: TradeSource;
  /** Optional reference to the originating entity (corp id, bond id, etc.). */
  sourceRef?: string;
  /** One quote snapshot per turn phase, avoiding quote reads for each payout. */
  quoteContext?: ConversionQuoteContext;
}

interface MarketMakerTradeResult {
  success: boolean;
  error?: string;
  fromAmount: number;
  toAmount: number;
  effectiveRate: number;
  spreadCharged: number;
  tradeHistoryId?: ObjectId;
}

/** Modern currencies whose anchor country still maps to its predecessor in the
 * era-blind identity table (RU→SUR, TR→TRL, PL→PLZ, RO→ROL, BG→BGL). The live
 * exchangeRates doc is keyed by country, so the shared anchor backs both codes. */
const MODERN_SHARED_ANCHOR_CURRENCIES = new Set<CurrencyCode>(["RUB", "TRY", "PLN", "RON", "BGN"]);

/**
 * Look up the anchor countryId whose exchangeRates doc backs a currency.
 * Uses the explicit {@link CURRENCY_ANCHOR_COUNTRY} map so EUR always resolves to
 * DE (the country that holds the live EUR rate), never to IE which has no doc.
 *
 * Returns null for a currency with no anchor, preserving the "Invalid currency
 * code" trade guard.
 */
export function getCountryForCurrency(currencyCode: CurrencyCode): CountryId | null {
  const anchor = CURRENCY_ANCHOR_COUNTRY[currencyCode];
  if (!anchor) return null;
  if (COUNTRY_CURRENCY_MAP[anchor] === currencyCode) return anchor;
  return MODERN_SHARED_ANCHOR_CURRENCIES.has(currencyCode) ? anchor : null;
}

/**
 * Get the cross rate between two currencies.
 * Cross rate = toRate / fromRate (units of toCurrency per 1 unit of fromCurrency).
 */
export function getCrossRate(fromRate: number, toRate: number): number {
  return toRate / fromRate;
}

/**
 * Route a spread fee that was already computed (or skimmed) by a NON-market-maker
 * cross-currency conversion — corp wallet FX on purchases, corp coupon/dividend
 * income, fund redemptions — into the central-bank system, using the same
 * destination-routing + split as {@link executeMarketMakerTrade}.
 *
 * `spreadFee` is denominated in `fromCurrency` (the outflow/spend currency). The
 * reserve slice accrues to the destination currency's CB as a foreign reserve;
 * forexRevenue stays with the source CB. No-op for a non-positive fee, a
 * same-currency conversion, or an unknown source currency.
 */
export async function distributeConversionSpread(
  db: Db,
  spreadFee: number,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode
): Promise<void> {
  if (!Number.isFinite(spreadFee) || spreadFee <= 0) return;
  if (fromCurrency === toCurrency) return;
  const fromCountryId = getCountryForCurrency(fromCurrency);
  if (!fromCountryId) return;
  const toCountryId = getCountryForCurrency(toCurrency);
  await distributeSpreadFee(db, spreadFee, fromCountryId, fromCurrency, toCountryId ?? undefined);
}

/**
 * Batch already-computed conversion spreads without changing per-fee rounding.
 * Corporation turns can produce thousands of fee rows that ultimately touch a
 * small, fixed set of central-bank documents. Accumulating their individually
 * rounded legs first collapses that work to at most one update per bank.
 */
export async function distributeConversionSpreadsBatch(
  db: Db,
  spreads: readonly {
    fee: number;
    fromCurrency: CurrencyCode;
    toCurrency: CurrencyCode;
  }[],
  settlement?: { key: string; turn: number }
): Promise<void> {
  const incrementsByBank = new Map<string, Record<string, number>>();
  const add = (bankId: string, field: string, amount: number) => {
    if (amount === 0) return;
    const increments = incrementsByBank.get(bankId) ?? {};
    increments[field] = (increments[field] ?? 0) + amount;
    incrementsByBank.set(bankId, increments);
  };

  for (const { fee, fromCurrency, toCurrency } of spreads) {
    if (!Number.isFinite(fee) || fee <= 0 || fromCurrency === toCurrency) continue;
    const fromCountryId = getCountryForCurrency(fromCurrency);
    if (!fromCountryId) continue;
    const toCountryId = getCountryForCurrency(toCurrency);
    const reserveAmount = Math.round(fee * SPREAD_FEE_RESERVE_RATIO);
    const revenueAmount = Math.round(fee * SPREAD_FEE_FOREX_REVENUE_RATIO);
    add(getBankId(fromCountryId), "forexRevenue", revenueAmount);
    add(
      getBankId(toCountryId ?? fromCountryId),
      `spreadFeeReserveBalances.${fromCurrency}`,
      reserveAmount
    );
  }

  const operations: AnyBulkWriteOperation<CentralBank>[] = [...incrementsByBank].map(
    ([bankId, increments]) => ({
      updateOne: {
        filter: { _id: bankId },
        update: { $inc: increments },
        upsert: true,
      },
    })
  );
  if (!settlement) {
    if (operations.length) await centralBanksCollection(db).bulkWrite(operations);
    return;
  }
  if (!settlement.key || !Number.isInteger(settlement.turn) || settlement.turn < 0)
    throw new Error("Conversion spread settlement requires a stable turn key");
  const matchesReceipt = (receipt: { kind?: string; status?: string; turn?: number } | null) =>
    receipt?.kind === "conversion_spread_distribution" &&
    receipt.status === "applied" &&
    receipt.turn === settlement.turn;
  try {
    await withSessionDb(db, async (transactionDb) => {
      const receipts = bankMoneyMovesCollection<{
        _id: string;
        kind: string;
        status: string;
        turn: number;
        currency: string;
        legs: [];
        projections: [];
        createdAt: Date;
        spreadDistribution: typeof operations;
      }>(transactionDb);
      const existing = await receipts.findOne({ _id: settlement.key });
      if (existing) {
        if (!matchesReceipt(existing))
          throw new Error("Conversion spread receipt requires reconciliation");
        return;
      }
      await receipts.insertOne({
        _id: settlement.key,
        kind: "conversion_spread_distribution",
        status: "applied",
        turn: settlement.turn,
        currency: "MULTI",
        legs: [],
        projections: [],
        createdAt: new Date(),
        spreadDistribution: operations,
      });
      if (operations.length) await centralBanksCollection(transactionDb).bulkWrite(operations);
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      const completed = await bankMoneyMovesCollection<{
        _id: string;
        kind: string;
        status: string;
        turn: number;
      }>(db).findOne({ _id: settlement.key });
      if (matchesReceipt(completed)) return;
    }
    throw error;
  }
}

/**
 * Best-effort {@link distributeConversionSpread} for post-commit route side
 * effects (sector acquisition / takeover / relocation): the payer's spread is
 * already removed, so a transient CB-write failure must never reverse or fail
 * the committed transaction — swallow it rather than throw.
 */
export async function safeDistributeConversionSpread(
  db: Db,
  spreadFee: number,
  fromCurrency: CurrencyCode,
  toCurrency: CurrencyCode
): Promise<void> {
  try {
    await distributeConversionSpread(db, spreadFee, fromCurrency, toCurrency);
  } catch {
    /* post-commit side effect — never fail the originating transaction */
  }
}

/**
 * UI shows 2dp face amounts; stored balances can sit slightly below that rounding (float history).
 * Reject only when the request meaningfully exceeds available; otherwise clamp to available.
 */
function resolveMarketMakerSpend(
  requested: number,
  available: number,
  currency: CurrencyCode
): { spend: number } | { error: string } {
  const tolerance = currency === "JPY" ? 1 : 0.02;
  if (!Number.isFinite(requested) || requested <= 0) {
    return { error: "Invalid amount" };
  }
  if (!Number.isFinite(available) || available < 0) {
    return { error: `Insufficient ${currency} balance` };
  }
  if (requested > available + tolerance) {
    return { error: `Insufficient ${currency} balance` };
  }
  return { spend: Math.min(requested, available) };
}

/**
 * Execute an instant market maker trade at current rates plus the spread (and,
 * for a player's own trade, the size and liquidity fee from tradeFees.ts).
 * - Deducts fromCurrency from character's personal balance
 * - Credits toCurrency to character's personal balance
 * - Records trade in tradeHistory
 * - Distributes spread fee (50% destroy, 50% central bank)
 *
 * The spread is deducted from the source amount before conversion:
 *   netAmount = amount - spreadFee
 *   toAmount = netAmount * crossRate
 */
async function executeMarketMakerTradeInner(
  db: Db,
  params: MarketMakerTradeParams
): Promise<MarketMakerTradeResult> {
  const { characterId, fromCurrency, toCurrency, amount, turn, source, sourceRef } = params;

  // Guard: same-currency trades are nonsensical
  if (fromCurrency === toCurrency) {
    return {
      success: false,
      error: "Cannot trade a currency for itself",
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }

  const fromCountryId = getCountryForCurrency(fromCurrency);
  const toCountryId = getCountryForCurrency(toCurrency);

  if (!fromCountryId || !toCountryId) {
    return {
      success: false,
      error: "Invalid currency code",
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }

  const collection = params.collectionName ?? "characters";
  const charDoc = await db
    .collection(collection)
    .findOne(
      { _id: characterId },
      { projection: { [`currencyBalances.personal.${fromCurrency}`]: 1 } }
    );
  const available =
    (charDoc as { currencyBalances?: { personal?: Partial<Record<CurrencyCode, number>> } } | null)
      ?.currencyBalances?.personal?.[fromCurrency] ?? 0;

  const spendResolution = resolveMarketMakerSpend(amount, available, fromCurrency);
  if ("error" in spendResolution) {
    return {
      success: false,
      error: spendResolution.error,
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }
  const spendAmount = spendResolution.spend;

  const [rawFromExRate, rawToExRate, union] = params.quoteContext
    ? ([
        params.quoteContext.quotes.get(fromCurrency) ?? null,
        params.quoteContext.quotes.get(toCurrency) ?? null,
        params.quoteContext.union,
      ] as const)
    : await Promise.all([
        exchangeRatesCollection(db).findOne({ _id: fromCountryId }),
        exchangeRatesCollection(db).findOne({ _id: toCountryId }),
        loadEuroMonetaryUnion(db),
      ]);

  const [fromExRate, toExRate] = await resolveEuroConversionQuotes(
    db,
    rawFromExRate,
    rawToExRate,
    union,
    params.quoteContext?.quotes
  );
  if (!fromExRate || !toExRate) {
    return {
      success: false,
      error: "Exchange rate not found for one or both currencies",
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }

  const fixedCrossRate = euroLedgerCrossRate(union, fromCurrency, toCurrency);

  // Guard against malformed rate documents. If either `.rate` is non-finite
  // or non-positive, getCrossRate() returns NaN/Infinity and Math.floor of
  // that propagates into the $inc update — the source balance still gets
  // debited while the credit side is silently dropped by the driver. The
  // turn-269 NaN cascade (gdpGrowth NaN → computeMacroTarget NaN →
  // exchangeRates.rate NaN) triggered exactly this on turns 270–277 and
  // drained ~$41M from a single bond-maturity payout. Reject up front so
  // the source balance is never touched on a broken rate.
  if (
    fixedCrossRate == null &&
    (!Number.isFinite(fromExRate.rate) ||
      fromExRate.rate <= 0 ||
      !Number.isFinite(toExRate.rate) ||
      toExRate.rate <= 0)
  ) {
    return {
      success: false,
      error: "Exchange rate is invalid for one or both currencies",
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }

  // Calculate spread and net conversion (use resolved spend — may clamp float/display mismatch).
  // The source currency chair's spread-strength (0.5–1.5×) scales the fee; read
  // from the already-loaded fromExRate doc so the hot path takes no extra query.
  const spreadStrength = clampForexSpreadStrength(fromExRate.forexSpreadStrength);
  // A player's own trade also pays for its size (measured across their whole
  // lookback, so splitting does not help) and for how quiet the two currencies
  // are. Conversions the game makes for them (dividends, coupons, purchases)
  // keep the plain spread.
  const tradeAnchor =
    fixedCrossRate == null && fromExRate.rate > 0 ? spendAmount / fromExRate.rate : undefined;
  let feeRate = MARKET_MAKER_SPREAD * spreadStrength;
  if (fixedCrossRate == null && tradeAnchor !== undefined && isPlayerTradeSource(source)) {
    feeRate = playerTradeFeeRate({
      baseSpread: feeRate,
      tradeAnchor,
      priorAnchor: await loadTraderRecentForexAnchor(db, characterId, turn),
      // The stored documents carry the volumes; a resolved euro quote does not.
      fromVolumeAnchor: recentVolumeAnchorOf(rawFromExRate),
      toVolumeAnchor: recentVolumeAnchorOf(rawToExRate),
    });
  }
  const spreadFee = fixedCrossRate == null ? calculateSpreadFee(spendAmount, feeRate) : 0;
  const netAmount = spendAmount - spreadFee;
  const crossRate = fixedCrossRate ?? getCrossRate(fromExRate.rate, toExRate.rate);
  // Whole ledger units round down within the union so repeated conversions
  // cannot manufacture value from rounding now that there is no FX spread.
  const toAmount =
    fixedCrossRate == null ? Math.round(netAmount * crossRate) : Math.floor(netAmount * crossRate);

  // Belt-and-braces: guard against non-finite derived values even when the
  // rate inputs passed the check above (extreme denormals, etc.). Fail before
  // writing so the fromCurrency isn't debited without a matching credit.
  if (!Number.isFinite(crossRate) || crossRate <= 0 || !Number.isFinite(toAmount)) {
    return {
      success: false,
      error: "Exchange rate is invalid for one or both currencies",
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }

  if (fixedCrossRate != null && toAmount <= 0)
    return {
      success: false,
      error: "Amount is too small to convert into whole ledger units",
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };

  if (params.commandId) {
    if (collection !== "characters")
      throw new Error("Residual FX receipts require a regular character");
    return (await settleMarketMakerReceipt(
      db,
      { ...params, commandId: params.commandId },
      {
        fromCountryId,
        toCountryId,
        spend: spendAmount,
        received: toAmount,
        rate: crossRate,
        fee: spreadFee,
        trade: {
          buyerCharacterId: characterId,
          sellerCharacterId: null,
          fromCurrency,
          toCurrency,
          amount: spendAmount,
          receivedAmount: toAmount,
          rate: crossRate,
          spread: spreadFee,
          ...(tradeAnchor !== undefined ? { anchorAmount: tradeAnchor } : {}),
          turn,
          createdAt: new Date(),
          source: source ?? "manual",
          ...(sourceRef ? { sourceRef } : {}),
        },
      }
    )) as unknown as MarketMakerTradeResult;
  }

  // Atomic balance update with race-condition guard:
  // The filter checks the character has sufficient fromCurrency before deducting.
  const deductInc = buildPersonalBalanceInc(-spendAmount, fromCurrency, true);
  const creditInc = buildPersonalBalanceInc(toAmount, toCurrency, true);

  const result = await db
    .collection(collection)
    .updateOne(
      { _id: characterId, [`currencyBalances.personal.${fromCurrency}`]: { $gte: spendAmount } },
      { $inc: { ...deductInc, ...creditInc } }
    );

  if (result.modifiedCount === 0) {
    return {
      success: false,
      error: `Insufficient ${fromCurrency} balance`,
      fromAmount: amount,
      toAmount: 0,
      effectiveRate: 0,
      spreadCharged: 0,
    };
  }

  // Record trade history
  const tradeEntry: Omit<TradeHistoryEntry, "_id"> = {
    buyerCharacterId: characterId,
    sellerCharacterId: null, // market maker
    fromCurrency,
    toCurrency,
    amount: spendAmount,
    receivedAmount: toAmount,
    rate: crossRate,
    spread: spreadFee,
    ...(tradeAnchor !== undefined ? { anchorAmount: tradeAnchor } : {}),
    turn,
    createdAt: new Date(),
    source: source ?? "manual",
    ...(sourceRef ? { sourceRef } : {}),
  };
  const { insertedId: tradeHistoryId } = await tradeHistoryCollection(db).insertOne(
    tradeEntry as TradeHistoryEntry
  );

  // Distribute spread fee: destroy sink; forexRevenue to the source currency's
  // CB; the reserve slice (in fromCurrency) accrues to the destination currency's
  // CB as a foreign reserve — so converting foreign income (coupons/dividends) to
  // home currency builds the recipient country's foreign-currency reserves in the
  // outflow currency.
  await distributeSpreadFee(db, spreadFee, fromCountryId, fromCurrency, toCountryId);

  return {
    success: true,
    fromAmount: spendAmount,
    toAmount,
    effectiveRate: crossRate,
    spreadCharged: spreadFee,
    tradeHistoryId,
  };
}

/** Existing callers remain unchanged; a supplied identity freezes this conversion's quote. */
export async function executeMarketMakerTrade(
  db: Db,
  params: MarketMakerTradeParams
): Promise<MarketMakerTradeResult> {
  if (!params.commandId) return executeMarketMakerTradeInner(db, params);
  const request = { ...params, commandId: params.commandId };
  const prior = await replayMarketMakerReceipt(db, request);
  if (prior) return prior as unknown as MarketMakerTradeResult;
  const result = await executeMarketMakerTradeInner(db, params);
  if (!result.success)
    return (await recordMarketMakerRefusal(db, request, {
      ...result,
    })) as unknown as MarketMakerTradeResult;
  return result;
}
