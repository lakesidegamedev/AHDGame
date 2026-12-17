import { withSessionDb, afterCommit, boundSession } from "@/lib/db/sessionDb";
import { ObjectId, type Db } from "mongodb";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { IndexFund, IndexFundTransaction } from "@/lib/db/types/indexFund";
import { corpLiquidCapitalToAnchor } from "@/lib/currency/corporationCapital";
import { insertFundTransaction, insertFundTransactionsBulk } from "@/lib/indexFunds/fundQueries";
import { emitTx, emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";

/**
 * Index-fund-owned order-book buy orders.
 *
 * Funds may place limit *buy* orders against a corporation's public float that
 * rest on the order book. They fill either when the turn matcher sees the
 * market price at or below the limit, or when a shareholder submits a market
 * sell that the quote can cover. Sell quote placement and cancellation live
 * here as well.
 *
 * Money conservation: at placement the fund's `cashAnchor` is debited by the
 * full anchor escrow. On fill the matcher refunds `escrow - actualCost` back to
 * `cashAnchor`. A float fill routes cost to the issuer; a shareholder market
 * sell routes escrow to that seller. On cancel the unfilled escrow returns to
 * `cashAnchor`.
 */

/**
 * Atomically debit `amountAnchor` from a fund's `cashAnchor`, gated on a
 * sufficient balance. Returns false when the fund can't cover it (no mutation).
 */
async function atomicallyDebitFundCashAnchor(
  db: Db,
  fundId: ObjectId,
  amountAnchor: number
): Promise<boolean> {
  if (!Number.isFinite(amountAnchor) || amountAnchor <= 0) return false;
  const res = await indexFundsCollection(db).updateOne(
    { _id: fundId, cashAnchor: { $gte: amountAnchor } },
    { $inc: { cashAnchor: -amountAnchor }, $set: { updatedAt: new Date() } }
  );
  return res.matchedCount > 0;
}

/** Refund `amountAnchor` back to a fund's `cashAnchor`. */
async function refundFundCashAnchor(db: Db, fundId: ObjectId, amountAnchor: number): Promise<void> {
  if (!Number.isFinite(amountAnchor) || amountAnchor <= 0) return;
  const credit = await indexFundsCollection(db).updateOne(
    { _id: fundId },
    { $inc: { cashAnchor: amountAnchor }, $set: { updatedAt: new Date() } }
  );
  if (credit.matchedCount !== 1) throw new Error("Fund escrow recipient is missing");
}

async function fenceFundOrderBook(db: Db, fundId: ObjectId): Promise<IndexFund | null> {
  return indexFundsCollection(db).findOneAndUpdate(
    { _id: fundId },
    {
      $inc: { shareOrderRevision: 1 },
      $set: { updatedAt: new Date() },
    },
    {
      returnDocument: "after",
      projection: { name: 1, anchorCurrencyCode: 1, holdings: 1, cashAnchor: 1, mandate: 1 },
    }
  );
}

async function fenceIssuerQuote(
  db: Db,
  corp: PlaceFundShareBuyOrderInput["corp"]
): Promise<boolean> {
  const claim = await corporationsCollection(db).updateOne(
    {
      _id: corp._id,
      liquidCurrencyCode: corp.liquidCurrencyCode ?? { $exists: false },
      countryId: corp.countryId ?? { $exists: false },
    },
    { $inc: { shareMarketRevision: 1 } }
  );
  return claim.matchedCount === 1;
}

export interface PlaceFundShareBuyOrderInput {
  fund: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode">;
  corp: Pick<Corporation, "_id" | "liquidCurrencyCode" | "countryId">;
  shares: number;
  /** Premium limit price in the target corp's local currency. */
  limitPriceLocal: number;
  /** FX rate (local per 1 ₳) for the target corp's home currency. */
  fxRate: number;
  /** Game turn stamped on the ledger escrow row. */
  turn: number;
  /** Reused for a turn pass placing many fund bids. */
  thresholds?: TxThresholds;
  /** Reused turn cadence for transaction expiry during a quote pass. */
  turnLengthMinutes?: number;
  liquidityQuote?: { turn: number; referencePrice: number };
  /**
   * When set, the escrow transaction row is pushed here instead of inserted,
   * for a caller placing many bids that writes them in one insertMany.
   */
  txSink?: Omit<IndexFundTransaction, "_id">[];
  /** Caller flushes escrow ledger rows after completed bid placements. */
  ledgerSink?: TxInput[];
  /**
   * The caller has already established from the fund document it is looping
   * over that this is not a picked-stocks fund, so the defensive re-read of
   * `mandate` is unnecessary (it read the same document once per bid).
   */
  verifiedNotPickedStocks?: boolean;
}

export interface PlaceFundShareBuyOrderResult {
  ok: boolean;
  orderId?: ObjectId;
  reason?: string;
}

/**
 * Place a resting index-fund-owned limit buy order. Debits the fund's
 * `cashAnchor` by the anchor escrow up front, then inserts an `open` buy
 * `ShareOrder` carrying `placerFundId`, the corp-local `escrowAmount`, and the
 * debited `escrowAnchor`. No `characterId` is set.
 */
export async function placeFundShareBuyOrder(
  db: Db,
  input: PlaceFundShareBuyOrderInput
): Promise<PlaceFundShareBuyOrderResult> {
  return withSessionDb(db, (transactionDb) =>
    placeFundShareBuyOrderInTransaction(transactionDb, input)
  );
}

async function placeFundShareBuyOrderInTransaction(
  db: Db,
  input: PlaceFundShareBuyOrderInput
): Promise<PlaceFundShareBuyOrderResult> {
  const { fund, corp, shares, limitPriceLocal, fxRate } = input;
  const current = await fenceFundOrderBook(db, fund._id);
  if (!current || current.mandate?.mode === "picked_stocks")
    return { ok: false, reason: "This fund cannot place resting buy orders." };

  if (!Number.isFinite(shares) || shares <= 0) {
    return { ok: false, reason: "Invalid share quantity" };
  }
  if (!Number.isFinite(limitPriceLocal) || limitPriceLocal <= 0) {
    return { ok: false, reason: "Invalid limit price" };
  }

  // Escrow is stored in the corp's local currency (Option B) so partial fills
  // subtract cleanly. The fund pays from cashAnchor (₳), so convert local → ₳.
  const escrowAmount = shares * limitPriceLocal;
  const escrowAnchor = corpLiquidCapitalToAnchor(escrowAmount, corp, fxRate);

  if (!(await fenceIssuerQuote(db, corp)))
    return { ok: false, reason: "The issuer quote changed. Refresh before placing an order." };
  const debited = await atomicallyDebitFundCashAnchor(db, fund._id, escrowAnchor);
  if (!debited) {
    return { ok: false, reason: "Insufficient fund cash for escrow" };
  }

  const orderId = new ObjectId();
  const rows = fundBuyOrderRows(input, orderId, escrowAmount, escrowAnchor, new Date());
  try {
    await shareOrdersCollection(db).insertOne(rows.order);
    await insertFundTransaction(db, rows.escrowTx);
    await emitTx(db, rows.ledgerEntry, input.thresholds, {
      turnLengthMinutes: input.turnLengthMinutes,
    });
  } catch (err) {
    throw err;
  }

  return { ok: true, orderId };
}

/** The resting order, escrow transaction and escrow ledger row of one fund bid. */
function fundBuyOrderRows(
  input: PlaceFundShareBuyOrderInput,
  orderId: ObjectId,
  escrowAmount: number,
  escrowAnchor: number,
  now: Date
): {
  order: ShareOrder;
  escrowTx: Omit<IndexFundTransaction, "_id">;
  ledgerEntry: TxInput;
} {
  const { fund, corp, shares, limitPriceLocal } = input;
  const order = {
    _id: orderId,
    corporationId: corp._id,
    placerFundId: fund._id,
    type: "buy",
    shares,
    sharesRemaining: shares,
    pricePerShare: limitPriceLocal,
    escrowAmount,
    escrowAnchor,
    ...(input.liquidityQuote
      ? {
          liquidityProvider: true,
          liquidityQuotedTurn: input.liquidityQuote.turn,
          liquidityReferencePrice: input.liquidityQuote.referencePrice,
        }
      : {}),
    status: "open",
    createdAt: now,
    updatedAt: now,
  } as ShareOrder;
  const escrowTx = {
    fundId: fund._id,
    kind: "public_float_buy" as const,
    corporationId: corp._id,
    shares,
    amountAnchor: escrowAnchor,
    note: "limit_buy_order_escrow",
    createdAt: now,
  };
  // Fund-subject escrow leg. The debit already moved
  // cashAnchor, so this row evidences it (same order_escrow reason as the
  // character/corporation placement rows; the refund shares it so a
  // placement nets against its own cancel per currency). Fund-subject rows
  // never mirror, so this is the only ledger row for the debit.
  const ledgerEntry: TxInput = {
    type: "stock_order_escrow",
    turn: input.turn,
    createdAt: now,
    subjectType: "fund",
    subjectId: fund._id,
    subjectName: fund.name,
    amount: -escrowAnchor,
    anchorAmount: -escrowAnchor,
    currencyCode: fund.anchorCurrencyCode,
    counterpartyType: "system",
    counterpartyName: "Order book escrow",
    meta: {
      orderId: orderId.toString(),
      orderType: "buy",
      targetCorporationId: corp._id.toString(),
      escrowAmountAnchor: escrowAnchor,
    },
  };
  return { order, escrowTx, ledgerEntry };
}

export interface FundQuotePlacement {
  bid?: PlaceFundShareBuyOrderInput;
  /** A paired ask requires its bid to succeed. An ask-only placement has a retained bid. */
  ask?: Omit<PlaceFundShareSellOrderInput, "fund" | "reservedOpenShares">;
}

type FundQuoteResult = { bid?: PlaceFundShareBuyOrderResult; ask?: PlaceFundShareBuyOrderResult };
type QuoteAuditInputs = {
  thresholds?: TxThresholds;
  turnLengthMinutes?: number;
  ratesByCurrency?: ReadonlyMap<string, number>;
};

/**
 * Place one fund's bid/ask quote pairs in a fixed number of round trips. The
 * one-at-a-time path debits each bid's escrow against the running balance and
 * skips a pair whose bid it cannot fund; this replays exactly that decision
 * sequence in memory from the fund's current cash, then takes the whole
 * escrow in one balance-guarded debit and inserts every order together.
 * Returns null (nothing written) if the cash moved underneath, so the caller
 * can fall back to placing the quotes one at a time.
 */
export async function placeFundQuotesBatch(
  db: Db,
  fund: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode" | "holdings">,
  placements: readonly FundQuotePlacement[],
  reservedSharesByCorp: Map<string, number>,
  options?: { sequentialCashDebits?: boolean }
): Promise<{
  results: FundQuoteResult[];
  escrowTxs: Omit<IndexFundTransaction, "_id">[];
  ledgerEntries: TxInput[];
} | null> {
  return withSessionDb(db, (transactionDb) =>
    placeFundQuotesBatchInTransaction(
      transactionDb,
      fund,
      placements,
      reservedSharesByCorp,
      options?.sequentialCashDebits === true
    )
  );
}

async function placeFundQuotesBatchInTransaction(
  db: Db,
  fund: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode" | "holdings">,
  placements: readonly FundQuotePlacement[],
  reservedSharesByCorp: Map<string, number>,
  sequentialCashDebits: boolean
): Promise<{
  results: FundQuoteResult[];
  escrowTxs: Omit<IndexFundTransaction, "_id">[];
  ledgerEntries: TxInput[];
} | null> {
  const current = await fenceFundOrderBook(db, fund._id);
  if (!current || current.mandate?.mode === "picked_stocks") return null;
  fund = { ...fund, ...current };
  const issuers = new Map(
    placements.flatMap(({ bid }) => (bid ? [[String(bid.corp._id), bid.corp] as const] : []))
  );
  if (issuers.size) {
    const fenced = await corporationsCollection(db).bulkWrite(
      [...issuers.values()].map((corp) => ({
        updateOne: {
          filter: {
            _id: corp._id,
            liquidCurrencyCode: corp.liquidCurrencyCode ?? { $exists: false },
            countryId: corp.countryId ?? { $exists: false },
          },
          update: { $inc: { shareMarketRevision: 1 } },
        },
      })),
      { ordered: false }
    );
    if (fenced.matchedCount !== issuers.size) return null;
  }
  const openAsks = placements.some((placement) => placement.ask)
    ? await shareOrdersCollection(db)
        .find(
          { placerFundId: fund._id, type: "sell", status: "open" },
          { projection: { corporationId: 1, sharesRemaining: 1 } }
        )
        .toArray()
    : [];
  const now = new Date();
  const { cash, totalEscrow, orders, escrowTxs, ledgerEntries, results, reserved } =
    planFundQuoteBatch({ ...fund, cashAnchor: current.cashAnchor }, placements, openAsks, now);
  if (orders.length > 0) {
    const debited = await indexFundsCollection(db).updateOne(
      { _id: fund._id, cashAnchor: current.cashAnchor },
      sequentialCashDebits
        ? { $set: { cashAnchor: cash, updatedAt: now } }
        : { $inc: { cashAnchor: -totalEscrow }, $set: { updatedAt: now } }
    );
    if (!debited.matchedCount) return null;
  }
  if (orders.length) {
    await shareOrdersCollection(db).insertMany(orders, { ordered: true });
    await insertFundTransactionsBulk(db, escrowTxs);
    await emitTxBulk(
      db,
      ledgerEntries,
      placements[0]?.bid?.thresholds ?? (await loadTxThresholds(db)),
      { turnLengthMinutes: placements[0]?.bid?.turnLengthMinutes }
    );
  }
  await afterCommit(db, () => {
    for (const [key, value] of reserved) reservedSharesByCorp.set(key, value);
  });
  return { results, escrowTxs: [], ledgerEntries: [] };
}

function planFundQuoteBatch(
  fund: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode" | "holdings" | "cashAnchor">,
  placements: readonly FundQuotePlacement[],
  openAsks: readonly Pick<ShareOrder, "corporationId" | "sharesRemaining">[],
  now: Date
) {
  let cash = fund.cashAnchor;
  let totalEscrow = 0;
  const reserved = new Map<string, number>();
  for (const order of openAsks) {
    const key = String(order.corporationId);
    reserved.set(key, (reserved.get(key) ?? 0) + order.sharesRemaining);
  }
  const orders: ShareOrder[] = [];
  const escrowTxs: Omit<IndexFundTransaction, "_id">[] = [];
  const ledgerEntries: TxInput[] = [];
  const results: FundQuoteResult[] = [];
  for (const { bid, ask } of placements) {
    const result: FundQuoteResult = {};
    if (bid) {
      const { shares, limitPriceLocal, corp, fxRate } = bid;
      if (!Number.isFinite(shares) || shares <= 0) {
        results.push({ bid: { ok: false, reason: "Invalid share quantity" } });
        continue;
      }
      if (!Number.isFinite(limitPriceLocal) || limitPriceLocal <= 0) {
        results.push({ bid: { ok: false, reason: "Invalid limit price" } });
        continue;
      }
      const escrowAmount = shares * limitPriceLocal;
      const escrowAnchor = corpLiquidCapitalToAnchor(escrowAmount, corp, fxRate);
      // Same gate as atomicallyDebitFundCashAnchor, against the running balance.
      if (!Number.isFinite(escrowAnchor) || escrowAnchor <= 0 || !(cash >= escrowAnchor)) {
        results.push({ bid: { ok: false, reason: "Insufficient fund cash for escrow" } });
        continue;
      }
      cash -= escrowAnchor;
      totalEscrow += escrowAnchor;
      const orderId = new ObjectId();
      const rows = fundBuyOrderRows({ ...bid, fund }, orderId, escrowAmount, escrowAnchor, now);
      orders.push(rows.order);
      escrowTxs.push(rows.escrowTx);
      ledgerEntries.push(rows.ledgerEntry);
      result.bid = { ok: true, orderId };
    }
    if (ask) {
      const corpKey = ask.corp._id.toString();
      const held = reserved.get(corpKey) ?? 0;
      const decision = fundSellOrderDecision(fund, { ...ask, reservedOpenShares: held });
      if (!decision.ok) {
        result.ask = decision;
      } else {
        const askId = new ObjectId();
        orders.push(fundSellOrderDoc({ ...ask, fund }, askId, now));
        reserved.set(corpKey, held + ask.shares);
        result.ask = { ok: true, orderId: askId };
      }
    }
    results.push(result);
  }
  return { cash, totalEscrow, orders, escrowTxs, ledgerEntries, results, reserved };
}

class QuoteBatchGuardMiss extends Error {}

/** Settle a facility chunk with one issuer fence and one fund debit per document. */
export async function placeFacilityQuoteChunk(
  db: Db,
  groups: readonly { fundId: ObjectId; placements: readonly FundQuotePlacement[] }[],
  options: QuoteAuditInputs & { sequentialCashDebits?: boolean }
): Promise<Array<ReturnType<typeof planFundQuoteBatch>["results"]> | null> {
  const ids = groups.map((group) => group.fundId);
  try {
    return await withSessionDb(db, async (db) => {
      const now = new Date();
      const funds = indexFundsCollection(db);
      const currentFunds = await funds
        .find(
          { _id: { $in: ids } },
          { projection: { name: 1, anchorCurrencyCode: 1, holdings: 1, cashAnchor: 1, mandate: 1 } }
        )
        .toArray();
      if (
        currentFunds.length !== ids.length ||
        currentFunds.some((fund) => fund.mandate?.mode === "picked_stocks")
      )
        throw new QuoteBatchGuardMiss();
      const fundById = new Map(currentFunds.map((fund) => [String(fund._id), fund]));

      const askFundIds = groups
        .filter((group) => group.placements.some((p) => p.ask))
        .map((group) => group.fundId);
      const orders = shareOrdersCollection(db);
      const openAsks = askFundIds.length
        ? await orders
            .find(
              { placerFundId: { $in: askFundIds }, type: "sell", status: "open" },
              { projection: { placerFundId: 1, corporationId: 1, sharesRemaining: 1 } }
            )
            .toArray()
        : [];
      const asksByFund = new Map<string, ShareOrder[]>();
      for (const ask of openAsks) {
        const key = String(ask.placerFundId);
        const asks = asksByFund.get(key) ?? [];
        asks.push(ask);
        asksByFund.set(key, asks);
      }

      const issuers = new Map<
        string,
        { corp: PlaceFundShareBuyOrderInput["corp"]; count: number }
      >();
      for (const { placements } of groups) {
        const distinct = new Map(
          placements.flatMap(({ bid }) => (bid ? [[String(bid.corp._id), bid.corp] as const] : []))
        );
        for (const [id, corp] of distinct) {
          const prior = issuers.get(id);
          if (
            prior &&
            (prior.corp.countryId !== corp.countryId ||
              prior.corp.liquidCurrencyCode !== corp.liquidCurrencyCode)
          )
            throw new QuoteBatchGuardMiss();
          issuers.set(id, { corp, count: (prior?.count ?? 0) + 1 });
        }
      }
      if (issuers.size) {
        const fenced = await corporationsCollection(db).bulkWrite(
          [...issuers.values()].map(({ corp, count }) => ({
            updateOne: {
              filter: {
                _id: corp._id,
                liquidCurrencyCode: corp.liquidCurrencyCode ?? { $exists: false },
                countryId: corp.countryId ?? { $exists: false },
              },
              update: { $inc: { shareMarketRevision: count } },
            },
          })),
          { ordered: false }
        );
        if (fenced.matchedCount !== issuers.size) throw new QuoteBatchGuardMiss();
      }

      const plans = groups.map(({ fundId, placements }) => {
        const fund = fundById.get(String(fundId))!;
        return {
          fund,
          plan: planFundQuoteBatch(fund, placements, asksByFund.get(String(fundId)) ?? [], now),
        };
      });
      // Fence every fund even when none of its quotes fit, as the single-fund path does.
      const fenced = await funds.bulkWrite(
        plans.map(({ fund, plan }) => ({
          updateOne: {
            filter: { _id: fund._id, cashAnchor: fund.cashAnchor },
            update: {
              $inc: {
                shareOrderRevision: 1,
                ...(!options.sequentialCashDebits && plan.totalEscrow
                  ? { cashAnchor: -plan.totalEscrow }
                  : {}),
              },
              $set: {
                updatedAt: now,
                ...(options.sequentialCashDebits && plan.totalEscrow
                  ? { cashAnchor: plan.cash }
                  : {}),
              },
            },
          },
        })),
        { ordered: false }
      );
      if (fenced.matchedCount !== plans.length) throw new QuoteBatchGuardMiss();

      const quoteOrders = plans.flatMap(({ plan }) => plan.orders);
      if (quoteOrders.length) await orders.insertMany(quoteOrders, { ordered: true });
      const ledgerEntries = plans.flatMap(({ plan }) => plan.ledgerEntries);
      if (ledgerEntries.length) {
        await insertFundTransactionsBulk(
          db,
          plans.flatMap(({ plan }) => plan.escrowTxs)
        );
        await emitTxBulk(db, ledgerEntries, options.thresholds ?? (await loadTxThresholds(db)), {
          turnLengthMinutes: options.turnLengthMinutes,
          ratesByCurrency: options.ratesByCurrency,
        });
      }
      return plans.map(({ plan }) => plan.results);
    });
  } catch (error) {
    if (boundSession(db) || !(error instanceof QuoteBatchGuardMiss)) throw error;
    return null;
  }
}

export interface PlaceFundShareSellOrderInput {
  fund: Pick<IndexFund, "_id" | "name" | "holdings">;
  corp: Pick<Corporation, "_id">;
  shares: number;
  /** Ask price in the target corporation's local currency. */
  limitPriceLocal: number;
  liquidityQuote?: { turn: number; referencePrice: number };
  /** Open asks already loaded by a caller placing several quotes for this fund. */
  reservedOpenShares?: number;
}

/**
 * Place an executable fund-owned ask without moving inventory at quote time.
 * Existing open asks reserve their remaining shares for the availability
 * check. Settlement performs guarded debits against both the cap table and the
 * fund holdings ledger, so a concurrent redemption cannot create shares.
 */
export async function placeFundShareSellOrder(
  db: Db,
  input: PlaceFundShareSellOrderInput
): Promise<PlaceFundShareBuyOrderResult> {
  return withSessionDb(db, (transactionDb) =>
    placeFundShareSellOrderInTransaction(transactionDb, input)
  );
}

async function placeFundShareSellOrderInTransaction(
  db: Db,
  input: PlaceFundShareSellOrderInput
): Promise<PlaceFundShareBuyOrderResult> {
  const corp = input.corp;
  const fund = await fenceFundOrderBook(db, input.fund._id);
  if (!fund) return { ok: false, reason: "Fund is missing" };
  const reserved = (
    await shareOrdersCollection(db)
      .find(
        { placerFundId: fund._id, corporationId: corp._id, type: "sell", status: "open" },
        { projection: { sharesRemaining: 1 } }
      )
      .toArray()
  ).reduce((sum, order) => sum + order.sharesRemaining, 0);
  const decision = fundSellOrderDecision(fund, { ...input, reservedOpenShares: reserved });
  if (!decision.ok) return decision;

  const orderId = new ObjectId();
  await shareOrdersCollection(db).insertOne(fundSellOrderDoc(input, orderId, new Date()));
  return { ok: true, orderId };
}

/** Validation and inventory check of one fund ask, given its open reservations. */
function fundSellOrderDecision(
  fund: Pick<IndexFund, "holdings">,
  input: Pick<PlaceFundShareSellOrderInput, "corp" | "shares" | "limitPriceLocal"> & {
    reservedOpenShares: number;
  }
): PlaceFundShareBuyOrderResult {
  const { corp, shares, limitPriceLocal } = input;
  if (!Number.isFinite(shares) || shares <= 0) {
    return { ok: false, reason: "Invalid share quantity" };
  }
  if (!Number.isFinite(limitPriceLocal) || limitPriceLocal <= 0) {
    return { ok: false, reason: "Invalid limit price" };
  }
  const holding = fund.holdings.find((row) => row.corporationId.toString() === corp._id.toString());
  if ((holding?.shares ?? 0) - input.reservedOpenShares < shares) {
    return { ok: false, reason: "Insufficient unreserved fund shares" };
  }
  return { ok: true };
}

function fundSellOrderDoc(
  input: Pick<
    PlaceFundShareSellOrderInput,
    "fund" | "corp" | "shares" | "limitPriceLocal" | "liquidityQuote"
  >,
  orderId: ObjectId,
  now: Date
): ShareOrder {
  const { fund, corp, shares, limitPriceLocal } = input;
  return {
    _id: orderId,
    corporationId: corp._id,
    placerFundId: fund._id,
    type: "sell",
    shares,
    sharesRemaining: shares,
    pricePerShare: limitPriceLocal,
    escrowAmount: 0,
    ...(input.liquidityQuote
      ? {
          liquidityProvider: true,
          liquidityQuotedTurn: input.liquidityQuote.turn,
          liquidityReferencePrice: input.liquidityQuote.referencePrice,
        }
      : {}),
    status: "open",
    createdAt: now,
    updatedAt: now,
  } as ShareOrder;
}

/**
 * Cancel an open/partially-filled fund-owned buy order. Marks it `cancelled`
 * and refunds the remaining `escrowAnchor` to the fund's `cashAnchor`.
 *
 * The matcher decrements `escrowAnchor` proportionally on each partial fill, so
 * the stored value is exactly the un-filled escrow at cancel time - refund it
 * verbatim. No-op if the order is missing, not a fund order, or already closed.
 */
export async function cancelFundShareOrder(
  db: Db,
  orderId: ObjectId,
  turn?: number,
  options?: {
    /** Preloaded thresholds for the refund row; avoids a per-cancel read. */
    thresholds?: TxThresholds;
    /** Preloaded turn cadence for the transaction expiry date. */
    turnLengthMinutes?: number;
    /** Preloaded fund metadata; used only when it matches the claimed order. */
    fund?: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode">;
    /** Caller flushes refund rows after all completed cancellations. */
    ledgerSink?: TxInput[];
    expectedCorporationId?: ObjectId;
  }
): Promise<void> {
  return withSessionDb(db, (transactionDb) =>
    cancelFundShareOrderInTransaction(transactionDb, orderId, turn, options)
  );
}

async function cancelFundShareOrderInTransaction(
  db: Db,
  orderId: ObjectId,
  turn?: number,
  options?: {
    /** Preloaded thresholds for the refund row; avoids a per-cancel read. */
    thresholds?: TxThresholds;
    /** Preloaded turn cadence for the transaction expiry date. */
    turnLengthMinutes?: number;
    /** Preloaded fund metadata; used only when it matches the claimed order. */
    fund?: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode">;
    /** Caller flushes refund rows after all completed cancellations. */
    ledgerSink?: TxInput[];
    expectedCorporationId?: ObjectId;
  }
): Promise<void> {
  const scope = options?.expectedCorporationId
    ? { corporationId: options.expectedCorporationId }
    : {};
  // Atomically claim the order so a concurrent fill/cancel can't double-refund.
  const claimed = await shareOrdersCollection(db).findOneAndUpdate(
    {
      _id: orderId,
      ...scope,
      status: "open",
      placerFundId: { $exists: true },
      activeShareFillKey: { $exists: false },
    },
    { $set: { status: "cancelled", updatedAt: new Date() } },
    { returnDocument: "before" }
  );

  if (!claimed) {
    const remaining = await shareOrdersCollection(db).findOne(
      { _id: orderId, ...scope },
      { projection: { status: 1 } }
    );
    if (remaining?.status === "open")
      throw new Error("Fund order is settling; escrow remains held");
    return;
  }
  if (!claimed.placerFundId) {
    // Not a fund order - restore status; this helper only handles fund orders.
    await shareOrdersCollection(db).updateOne(
      { _id: orderId, status: "cancelled" },
      { $set: { status: "open" } }
    );
    return;
  }

  const refundAnchor = claimed.escrowAnchor ?? 0;
  if (refundAnchor > 0) {
    await refundFundCashAnchor(db, claimed.placerFundId, refundAnchor);
    // Fund-subject refund leg for the cash just credited back.
    // Same order_escrow reason as the placement row so the pair nets per
    // currency. The claim above guarantees exactly one refund per order, so
    // exactly one row. No-op refunds (fully-filled escrow already zeroed)
    // move no cash and emit nothing.
    if (turn !== undefined) {
      const fund =
        options?.fund?._id.toString() === claimed.placerFundId.toString()
          ? options.fund
          : await indexFundsCollection(db).findOne(
              { _id: claimed.placerFundId },
              { projection: { name: 1, anchorCurrencyCode: 1 } }
            );
      if (fund) {
        const now = new Date();
        const ledgerEntry: TxInput = {
          type: "stock_order_refund",
          turn,
          createdAt: now,
          subjectType: "fund",
          subjectId: claimed.placerFundId,
          subjectName: fund.name,
          amount: refundAnchor,
          anchorAmount: refundAnchor,
          currencyCode: fund.anchorCurrencyCode,
          counterpartyType: "system",
          counterpartyName: "Order book escrow",
          meta: {
            orderId: orderId.toString(),
            orderType: claimed.type,
            targetCorporationId: claimed.corporationId.toString(),
            escrowAmountAnchor: refundAnchor,
          },
        };
        await emitTx(db, ledgerEntry, options?.thresholds, {
          turnLengthMinutes: options?.turnLengthMinutes,
        });
      }
    }
  }
}

/**
 * Cancel many open orders of one fund in three round trips: claim them in one
 * bulk write, read back exactly which claims landed, refund their remaining
 * escrow in one credit. Same claim-then-refund order, refund amounts and
 * refund rows as {@link cancelFundShareOrder} one at a time; an order another
 * worker already filled or cancelled is left alone. Returns true once the
 * orders are handled.
 */
export async function cancelFundShareOrdersBatch(
  db: Db,
  fund: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode">,
  orderIds: readonly ObjectId[],
  turn: number | undefined,
  options: QuoteAuditInputs & { ledgerSink: TxInput[] }
): Promise<boolean> {
  return cancelFacilityQuoteChunk(db, [{ fund, orderIds }], turn, options);
}

export async function cancelFacilityQuoteChunk(
  db: Db,
  groups: readonly {
    fund: Pick<IndexFund, "_id" | "name" | "anchorCurrencyCode">;
    orderIds: readonly ObjectId[];
  }[],
  turn: number | undefined,
  options: QuoteAuditInputs
): Promise<boolean> {
  const items = groups.flatMap(({ fund, orderIds }) => {
    const ids = new Map(orderIds.map((_id) => [String(_id), _id]));
    return [...ids.values()].map((_id) => ({ fund, _id }));
  });
  if (!items.length) return true;
  return withSessionDb(db, async (db) => {
    const claimId = new ObjectId();
    const now = new Date();
    const orders = shareOrdersCollection(db);
    await orders.bulkWrite(
      items.map(({ fund, _id }) => ({
        updateOne: {
          filter: {
            _id,
            status: "open",
            placerFundId: fund._id,
            activeShareFillKey: { $exists: false },
          },
          update: { $set: { status: "cancelled", updatedAt: now, cancelClaimId: claimId } },
        },
      })),
      { ordered: false }
    );
    const claimed = await orders
      .find(
        {
          _id: { $in: items.map(({ _id }) => _id) },
          cancelClaimId: claimId,
          escrowAnchor: { $gt: 0 },
        },
        { projection: { type: 1, corporationId: 1, escrowAnchor: 1, placerFundId: 1 } }
      )
      .toArray();
    const claimedById = new Map(claimed.map((order) => [String(order._id), order]));
    const refundByFund = new Map<string, { id: ObjectId; amount: number }>();
    const entries: TxInput[] = [];
    for (const { fund, _id } of items) {
      const order = claimedById.get(String(_id));
      if (!order?.placerFundId?.equals(fund._id)) continue;
      const amount = order.escrowAnchor ?? 0;
      const fundKey = String(fund._id);
      refundByFund.set(fundKey, {
        id: fund._id,
        amount: (refundByFund.get(fundKey)?.amount ?? 0) + amount,
      });
      if (turn === undefined) continue;
      entries.push({
        type: "stock_order_refund",
        turn,
        createdAt: now,
        subjectType: "fund",
        subjectId: fund._id,
        subjectName: fund.name,
        amount,
        anchorAmount: amount,
        currencyCode: fund.anchorCurrencyCode,
        counterpartyType: "system",
        counterpartyName: "Order book escrow",
        meta: {
          orderId: order._id.toString(),
          orderType: order.type,
          targetCorporationId: order.corporationId.toString(),
          escrowAmountAnchor: amount,
        },
      });
    }
    const refunds = [...refundByFund.values()].filter(
      ({ amount }) => Number.isFinite(amount) && amount > 0
    );
    if (refunds.length) {
      const credited = await indexFundsCollection(db).bulkWrite(
        refunds.map(({ id, amount }) => ({
          updateOne: {
            filter: { _id: id },
            update: { $inc: { cashAnchor: amount }, $set: { updatedAt: now } },
          },
        })),
        { ordered: false }
      );
      if (credited.matchedCount !== refunds.length)
        throw new Error("Fund escrow recipient is missing");
    }
    if (entries.length) {
      await emitTxBulk(db, entries, options.thresholds ?? (await loadTxThresholds(db)), {
        turnLengthMinutes: options.turnLengthMinutes,
        ratesByCurrency: options.ratesByCurrency,
      });
    }
    return true;
  });
}
