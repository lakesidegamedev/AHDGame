/**
 * Title advertising moves the buyer's frozen native cash to the quoted outlets.
 * `settleProductAdvertisingObligations` debits each funded order into the
 * clearing pool, publishes its receipt, then pays every owed seller in one
 * netted clearing transition (see productAdvertisingClearing.ts).
 *
 * The order's per-seller table (one allocation per advertising seller) is
 * written once per pass to its own keyed document, never into the settle loop's
 * journal record: that record is read back for every projection it applies, and
 * the table is far larger than those projections.
 */
import { ObjectId, type Collection, type Db, type Document } from "mongodb";
import type { MediaProductAdvertisingObligationV1 } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { ProductAdvertisingDenominationWitness } from "@/lib/products/rules/productAdvertising";
import type { BankingTransition, TransitionLeg } from "@/lib/banking/rules/boundary";
import { oid } from "@/lib/banking/rules/boundary";
import {
  resumeSettlement,
  settleTransition,
  reviveObjectIds,
} from "@/lib/banking/settlementJournal";
import { legStamp, SETTLED_KEYS_CAP } from "@/lib/banking/moneyMove";
import {
  representedCashDelta,
  cashDeltaIsRepresented,
} from "@/lib/banking/rules/representedCashDelta";
import { checkBalancedTransfer } from "@/lib/banking/rules/invariants";
import { KeyedQueue, interleaveByKey, runInLanes } from "@/lib/turn/settlementLanes";
import {
  quoteFundedProductAdvertising,
  type ProductAdvertisingObligation,
  type ProductAdvertisingSellerQuote,
} from "@/lib/products/rules/productAdvertising";
import {
  ADVERTISING_FAMILY,
  CLEARING_POOL_BALANCE_PATH,
  PRODUCT_ADVERTISING_CLEARING_COLLECTION,
  PRODUCT_ADVERTISING_PAYABLES_COLLECTION,
  clearProductAdvertisingPayables,
  clearingPoolId,
  denominationConditions,
  dropProductAdvertisingAllocations,
  ensureClearingPool,
  recordProductAdvertisingAllocations,
  type ProductAdvertisingFamily,
  type ProductAdvertisingPayable,
  type ProductAdvertisingPayableAllocation,
} from "@/lib/products/productAdvertisingClearing";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { productAdvertisingPayablesCollection } from "@/lib/db/repositories/productAdvertisingPayables";
import { productAdvertisingClearingCollection } from "@/lib/db/repositories/productAdvertisingClearing";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { productAdvertisingCashWitness } from "./productAdvertisingLedger";
import { loadExchangeRatesMap } from "@/lib/lineOfCredit/netWorth";

export type { ProductAdvertisingFamily } from "@/lib/products/productAdvertisingClearing";

/**
 * Concurrent buyers per settlement pass. Each order is a chain of about twenty
 * dependent journal round trips, so buyers whose orders share no document
 * settle side by side, as operating cash does.
 */
const PRODUCT_ADVERTISING_LANES = 8;

export type MediaAdvertisingSellerQuote = ProductAdvertisingSellerQuote;

export function createMediaProductAdvertisingObligation(input: {
  buyerCorporationId: string;
  projectId: string;
  turn: number;
  amountAnchor: number;
  buyerCurrencyCode: CurrencyCode;
  buyerLocalPerAnchor: number;
  buyerDenomination: ProductAdvertisingDenominationWitness;
  sellers: readonly MediaAdvertisingSellerQuote[];
}): MediaProductAdvertisingObligationV1 | null {
  if (!Number.isSafeInteger(input.turn) || !input.projectId || !input.buyerCorporationId) {
    return null;
  }
  const quote = quoteFundedProductAdvertising({
    amountAnchor: input.amountAnchor,
    buyer: {
      corporationId: input.buyerCorporationId,
      currencyCode: input.buyerCurrencyCode,
      localPerAnchor: input.buyerLocalPerAnchor,
      ...input.buyerDenomination,
    },
    sellers: input.sellers,
  });
  if (!quote) return null;
  return {
    projectId: input.projectId,
    turn: input.turn,
    ...quote,
  };
}

export function productAdvertisingSettlementKey(
  corporationId: string,
  obligation: Pick<ProductAdvertisingObligation, "projectId" | "turn">,
  family: ProductAdvertisingFamily = "media"
): string {
  const definition = ADVERTISING_FAMILY[family];
  return `${definition.journalPrefix}:${obligation.turn}:${corporationId}:${obligation.projectId}`;
}

/** Refuse a frozen order whose seller split does not add back up to the buyer debit. */
function assertBalancedOrder(key: string, obligation: ProductAdvertisingObligation): void {
  const buyerAnchor = obligation.buyerAmountLocal / obligation.buyerLocalPerAnchor;
  const sellerAnchor = obligation.sellerAllocations.reduce(
    (sum, seller) => sum + seller.amountLocal / seller.localPerAnchor,
    0
  );
  if (
    !Number.isFinite(buyerAnchor) ||
    buyerAnchor <= 0 ||
    obligation.sellerAllocations.length === 0
  ) {
    throw new Error(`Invalid frozen media advertising obligation ${key}`);
  }
  if (Math.abs(buyerAnchor - sellerAnchor) > 1e-6) {
    throw new Error(`Frozen media advertising allocations do not balance for ${key}`);
  }
}

/** The guarded buyer debit, identical in the pooled and legacy transitions. */
function buyerDebitLeg(
  corporationId: ObjectId,
  obligation: ProductAdvertisingObligation
): TransitionLeg {
  return {
    kind: "debit",
    amount: obligation.buyerAmountLocal,
    valuation: {
      currencyCode: obligation.buyerCurrencyCode,
      localPerAnchor: obligation.buyerLocalPerAnchor,
    },
    collection: "corporations",
    filter: {
      _id: oid(corporationId.toHexString()),
      liquidCapital: { $gte: obligation.buyerAmountLocal },
      $expr: {
        $eq: [
          {
            $size: {
              $filter: {
                input: {
                  $objectToArray: {
                    $ifNull: ["$operatingCashArrearsByCurrency", {}],
                  },
                },
                as: "arrear",
                cond: { $gt: ["$$arrear.v", 0] },
              },
            },
          },
          0,
        ],
      },
      $and: denominationConditions(obligation.buyerDenomination),
    },
    path: "liquidCapital",
    note: "Pay the frozen title advertising order from funded cash",
  };
}

function receiptProjection(
  corporationId: ObjectId,
  obligation: ProductAdvertisingObligation,
  family: ProductAdvertisingFamily
): BankingTransition["projections"][number] {
  const definition = ADVERTISING_FAMILY[family];
  return {
    collection: "corporations",
    filter: {
      _id: oid(corporationId.toHexString()),
      [definition.receiptField]: { $exists: false },
    },
    update: {
      $set: {
        [definition.receiptField]: {
          projectId: obligation.projectId,
          turn: obligation.turn,
          amountAnchor: obligation.amountAnchor,
          sellerCorporationIds: obligation.sellerAllocations.map((seller) => seller.corporationId),
        },
      } as Record<string, unknown>,
      $pull: {
        [definition.obligationsField]: {
          projectId: obligation.projectId,
          turn: obligation.turn,
        },
      } as Record<string, unknown>,
    },
    note: "Publish funded title advertising and clear its frozen obligation",
  };
}

function orderEvent(
  corporationId: ObjectId,
  obligation: ProductAdvertisingObligation,
  family: ProductAdvertisingFamily
): BankingTransition["event"] {
  return {
    kind: "monetary.executed",
    command: ADVERTISING_FAMILY[family].command,
    subjectType: "corporation",
    subjectId: corporationId.toHexString(),
    amount: obligation.amountAnchor,
    meta: {
      projectId: obligation.projectId,
      advertisingAmountAnchor: obligation.amountAnchor,
    },
  };
}

/**
 * Stage 1 of a funded order: the buyer debit lands in the clearing pool, the
 * order's frozen per-seller payables are recorded as owed, and the receipt is
 * published. Sellers are paid by the per-turn clearing transition.
 *
 * The payable records only the totals. The frozen per-seller table is written
 * once, before this move claims its key, under the same order key (see
 * `recordProductAdvertisingAllocations`), so the journal record this transition
 * freezes stays small.
 */
export function productAdvertisingTransition(
  corporationId: ObjectId,
  obligation: ProductAdvertisingObligation,
  family: ProductAdvertisingFamily = "media",
  witness: { turn: number; rates: Readonly<Partial<Record<CurrencyCode, number>>> } = {
    turn: obligation.turn,
    rates: {},
  }
): BankingTransition {
  const definition = ADVERTISING_FAMILY[family];
  const key = productAdvertisingSettlementKey(corporationId.toHexString(), obligation, family);
  assertBalancedOrder(key, obligation);
  if (obligation.sellerAllocations.some((seller) => !seller.denomination)) {
    throw new Error(`Frozen media advertising seller witness missing for ${key}`);
  }
  const poolId = clearingPoolId(family, obligation.buyerCurrencyCode);
  const payable: ProductAdvertisingPayable = {
    _id: key,
    clearingVersion: 1,
    family,
    turn: obligation.turn,
    buyerCorporationId: corporationId.toHexString(),
    projectId: obligation.projectId,
    poolId,
    poolCurrencyCode: obligation.buyerCurrencyCode,
    poolLocalPerAnchor: obligation.buyerLocalPerAnchor,
    poolAmountLocal: obligation.buyerAmountLocal,
  };
  return {
    key,
    kind: definition.kind,
    turn: obligation.turn,
    currency: obligation.buyerCurrencyCode,
    legs: [
      buyerDebitLeg(corporationId, obligation),
      {
        kind: "credit",
        amount: obligation.buyerAmountLocal,
        valuation: {
          currencyCode: obligation.buyerCurrencyCode,
          localPerAnchor: obligation.buyerLocalPerAnchor,
        },
        collection: PRODUCT_ADVERTISING_CLEARING_COLLECTION,
        filter: { _id: poolId },
        path: CLEARING_POOL_BALANCE_PATH,
        note: "Hold the title advertising order in the clearing pool",
      },
    ],
    projections: [
      {
        collection: PRODUCT_ADVERTISING_PAYABLES_COLLECTION,
        insert: payable as unknown as Record<string, unknown>,
        note: "Record the order's frozen seller payables as owed",
      },
      receiptProjection(corporationId, obligation, family),
      productAdvertisingCashWitness(
        key,
        witness.turn,
        [buyerDebitLeg(corporationId, obligation)],
        witness.rates
      ),
    ],
    event: orderEvent(corporationId, obligation, family),
  };
}

/**
 * The pre-clearing shape: one credit leg per seller in the order's own
 * transition. Orders journaled in this shape resume from their own record
 * through `resumeSettlement`; this builder is kept so tests and repair tools
 * can reproduce exactly what those records contain.
 */
export function legacyProductAdvertisingTransition(
  corporationId: ObjectId,
  obligation: ProductAdvertisingObligation,
  family: ProductAdvertisingFamily = "media"
): BankingTransition {
  const definition = ADVERTISING_FAMILY[family];
  const key = productAdvertisingSettlementKey(corporationId.toHexString(), obligation, family);
  assertBalancedOrder(key, obligation);
  const sellerLegs: TransitionLeg[] = obligation.sellerAllocations.map((seller, index) => ({
    kind: "credit" as const,
    amount: seller.amountLocal,
    valuation: {
      currencyCode: seller.currencyCode,
      localPerAnchor: seller.localPerAnchor,
    },
    collection: "corporations",
    filter: {
      _id: oid(seller.corporationId),
      $and: denominationConditions(seller.denomination),
    },
    path: "liquidCapital",
    note: `Fund title advertising allocation ${index + 1}`,
  }));
  return {
    key,
    kind: definition.kind,
    turn: obligation.turn,
    currency: obligation.buyerCurrencyCode,
    // The journal may retry only these frozen seller credits after a raw
    // denomination guard temporarily refuses them. The buyer debit remains
    // terminal and is never replayed.
    retryCreditLegOnGuardFailure: true,
    legs: [buyerDebitLeg(corporationId, obligation), ...sellerLegs],
    projections: [
      productAdvertisingCashWitness(key, obligation.turn, [
        buyerDebitLeg(corporationId, obligation),
        ...sellerLegs,
      ]),
      receiptProjection(corporationId, obligation, family),
    ],
    event: orderEvent(corporationId, obligation, family),
  };
}

/** Resume immutable title orders only after operating cash and arrears settle. */
export function mediaProductAdvertisingTransition(
  corporationId: ObjectId,
  obligation: MediaProductAdvertisingObligationV1
): BankingTransition {
  return productAdvertisingTransition(corporationId, obligation, "media");
}

type BatchBuyer = {
  _id: ObjectId;
  liquidCapital?: number;
  moneyMoveRevision?: number;
  pendingMoneyMoveReceipt?: unknown;
  settlementProjectionRevision?: number;
  pendingSettlementProjection?: unknown;
};

type BatchOrder = {
  buyer: BatchBuyer;
  transition: BankingTransition;
};

function duplicateOnly(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: number; writeErrors?: { code?: number }[] };
  if (Array.isArray(value.writeErrors) && value.writeErrors.length > 0)
    return value.writeErrors.every((entry) => entry.code === 11000);
  return value.code === 11000;
}

/** Fixed-id inserts can be retried after a partial unordered write. */
async function insertFixedDocuments(
  target: Collection<Document>,
  documents: Document[]
): Promise<void> {
  if (!documents.length) return;
  try {
    await target.insertMany(documents, { ordered: false });
  } catch (error) {
    if (!duplicateOnly(error)) throw error;
    const ids = documents.map((document) => document._id);
    const existing = await target
      .find({ _id: { $in: ids } } as never, { projection: { _id: 1 } })
      .toArray();
    const found = new Set(existing.map((document) => String(document._id)));
    const missing = documents.filter((document) => !found.has(String(document._id)));
    if (missing.length) {
      try {
        await target.insertMany(missing, { ordered: false });
      } catch (retryError) {
        if (!duplicateOnly(retryError)) throw retryError;
      }
    }
    const landed = await target
      .find({ _id: { $in: ids } } as never, { projection: { _id: 1 } })
      .toArray();
    if (landed.length !== new Set(ids.map(String)).size)
      throw new Error("Fixed-id projection batch needs journal recovery");
  }
}

/** A pool chunk is acknowledged before another can evict its delivery stamps. */
async function creditAdvertisingPoolChunk(
  db: Db,
  journal: Collection<Document & { _id: string }>,
  poolId: string,
  pool: Document | undefined,
  chunk: BatchOrder[],
  now: Date
): Promise<boolean> {
  const sum = chunk.reduce((total, order) => total + order.transition.legs[1].amount, 0);
  const balance = Number(pool?.cashLocal ?? 0);
  const revision = Number(pool?.moneyMoveRevision ?? 0);
  const valid =
    pool &&
    !pool.pendingMoneyMoveReceipt &&
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    cashDeltaIsRepresented(balance, sum);
  const credit = valid
    ? await productAdvertisingClearingCollection<Document & { _id: string }>(db).updateOne(
        {
          _id: poolId,
          moneyMoveRevision: pool!.moneyMoveRevision ?? { $exists: false },
          pendingMoneyMoveReceipt: { $exists: false },
          ...representedCashDelta(CLEARING_POOL_BALANCE_PATH, sum),
        },
        {
          $inc: { cashLocal: sum, moneyMoveRevision: 1 },
          $set: { updatedAt: now },
          $push: {
            settledKeys: {
              $each: chunk.map((order) => legStamp(order.transition.key, 1)),
              $slice: -SETTLED_KEYS_CAP,
            },
          },
        } as never
      )
    : { matchedCount: 0 };
  if (!credit.matchedCount) return false;
  pool!.cashLocal = balance + sum;
  pool!.moneyMoveRevision = revision + 1;
  const ack = await journal.bulkWrite(
    chunk.map(({ transition }) => ({
      updateOne: {
        filter: { _id: transition.key, status: "partial", "legs.0.applied": true },
        update: {
          $set: { "legs.1.applied": true, status: "applied", completedAt: now },
          $unset: { ackRevision: "" },
        },
      },
    })),
    { ordered: false }
  );
  return ack.modifiedCount === chunk.length;
}

/** Claim each order separately, then share the round trips for independent targets. */
async function batchProductAdvertisingOrders(
  db: Db,
  orders: BatchOrder[]
): Promise<Map<string, Awaited<ReturnType<typeof resumeSettlement>>>> {
  const outcomes = new Map<string, Awaited<ReturnType<typeof resumeSettlement>>>();
  if (orders.length < 2) return outcomes;
  const pools = await productAdvertisingClearingCollection<Document & { _id: string }>(db)
    .find(
      {
        _id: {
          $in: [...new Set(orders.map((order) => String(order.transition.legs[1].filter?._id)))],
        },
      },
      { projection: { _id: 1, cashLocal: 1, moneyMoveRevision: 1, pendingMoneyMoveReceipt: 1 } }
    )
    .toArray();
  const poolById = new Map(pools.map((pool) => [pool._id, pool]));
  const plannedBalances = new Map<string, number>();
  orders = orders.filter((order) => {
    if (
      !cashDeltaIsRepresented(
        Number(order.buyer.liquidCapital ?? 0),
        -order.transition.legs[0].amount
      )
    )
      return false;
    const poolId = String(order.transition.legs[1].filter?._id);
    const pool = poolById.get(poolId);
    const balance = plannedBalances.get(poolId) ?? Number(pool?.cashLocal ?? 0);
    const amount = order.transition.legs[1].amount;
    if (
      !pool ||
      pool.pendingMoneyMoveReceipt ||
      !Number.isSafeInteger(pool.moneyMoveRevision ?? 0) ||
      !cashDeltaIsRepresented(balance, amount)
    )
      return false;
    plannedBalances.set(poolId, balance + amount);
    return true;
  });
  if (orders.length < 2) return outcomes;
  const journal = bankMoneyMovesCollection<Document & { _id: string }>(db);
  const corporations = corporationsCollection(db);
  const now = new Date();
  const records = orders.map(({ transition }) => {
    if (checkBalancedTransfer(transition.legs, transition.key).length)
      throw new Error(`Unbalanced product advertising order ${transition.key}`);
    return {
      _id: transition.key,
      kind: transition.kind,
      turn: transition.turn,
      status: "partial",
      ackRevision: 0,
      genericMoneyMoveVersion: 2,
      transitionKind: transition.kind,
      currency: transition.currency,
      event: transition.event,
      createdAt: now,
      legs: transition.legs.map((leg) => ({
        ...leg,
        filter: reviveObjectIds(leg.filter),
        applied: false,
      })),
      projections: transition.projections.map((projection) => ({
        receiptProtocol: "protected_v1",
        collection: projection.collection,
        note: projection.note,
        claimedAt: null,
        appliedAt: null,
        applied: false,
        projection,
      })),
    };
  });
  try {
    await journal.insertMany(records, { ordered: false });
  } catch (error) {
    if (!duplicateOnly(error)) throw error;
    const claimed = new Set(
      (
        await journal
          .find(
            { _id: { $in: orders.map((order) => order.transition.key) } },
            { projection: { _id: 1 } }
          )
          .toArray()
      ).map((record) => record._id as string)
    );
    for (const order of orders) {
      const key = order.transition.key;
      outcomes.set(
        key,
        claimed.has(key)
          ? await resumeSettlement(db, key)
          : await settleTransition(db, order.transition)
      );
    }
    return outcomes;
  }

  const debitOps = orders.map(({ buyer, transition }) => {
    const leg = transition.legs[0];
    const revision = buyer.moneyMoveRevision ?? 0;
    const receipt = { key: transition.key, index: 0, generation: revision + 1, outcome: "applied" };
    return {
      updateOne: {
        filter: {
          $and: [
            reviveObjectIds(leg.filter),
            {
              _id: buyer._id,
              moneyMoveRevision: buyer.moneyMoveRevision ?? { $exists: false },
              pendingMoneyMoveReceipt: { $exists: false },
            },
            representedCashDelta("liquidCapital", -leg.amount),
          ],
        },
        update: {
          $inc: { liquidCapital: -leg.amount, moneyMoveRevision: 1 },
          $set: { updatedAt: now, pendingMoneyMoveReceipt: receipt },
          $push: {
            settledKeys: { $each: [legStamp(transition.key, 0)], $slice: -SETTLED_KEYS_CAP },
          },
        },
      },
    };
  });
  const debited = await corporations.bulkWrite(debitOps as never, { ordered: false });
  const landed = new Set<string>();
  if (debited.modifiedCount === debitOps.length) {
    for (const order of orders) landed.add(order.transition.key);
  } else {
    const receipts = await corporations
      .find(
        {
          _id: { $in: orders.map((order) => order.buyer._id) },
          "pendingMoneyMoveReceipt.key": { $in: orders.map((order) => order.transition.key) },
        } as never,
        { projection: { pendingMoneyMoveReceipt: 1 } }
      )
      .toArray();
    for (const row of receipts) {
      const receipt = (row as BatchBuyer).pendingMoneyMoveReceipt as { key?: string } | undefined;
      if (receipt?.key) landed.add(receipt.key);
    }
  }
  const successful = orders.filter((order) => landed.has(order.transition.key));
  if (successful.length) {
    const acknowledged = await journal.bulkWrite(
      successful.map(({ transition }) => ({
        updateOne: {
          filter: { _id: transition.key, status: "partial", "legs.0.applied": false },
          update: { $set: { "legs.0.applied": true }, $inc: { ackRevision: 1 } },
        },
      })),
      { ordered: false }
    );
    if (acknowledged.modifiedCount !== successful.length) {
      for (const order of orders)
        outcomes.set(order.transition.key, await resumeSettlement(db, order.transition.key));
      return outcomes;
    }
    await corporations.bulkWrite(
      successful.map(({ buyer, transition }) => ({
        updateOne: {
          filter: {
            _id: buyer._id,
            "pendingMoneyMoveReceipt.key": transition.key,
            "pendingMoneyMoveReceipt.index": 0,
          },
          update: { $unset: { pendingMoneyMoveReceipt: "" } },
        },
      })) as never,
      { ordered: false }
    );
  }
  for (const order of orders) {
    if (!landed.has(order.transition.key))
      outcomes.set(order.transition.key, await resumeSettlement(db, order.transition.key));
  }

  const byPool = new Map<string, BatchOrder[]>();
  for (const order of successful) {
    const poolId = String(order.transition.legs[1].filter?._id);
    const bucket = byPool.get(poolId) ?? [];
    bucket.push(order);
    byPool.set(poolId, bucket);
  }
  const projectedByPool = new Map<string, BatchOrder[]>();
  await runInLanes([...byPool], 4, async ([poolId, poolOrders]) => {
    const pool = poolById.get(poolId);
    const projected: BatchOrder[] = [];
    projectedByPool.set(poolId, projected);
    for (let start = 0; start < poolOrders.length; start += 150) {
      const chunk = poolOrders.slice(start, start + 150);
      if (!(await creditAdvertisingPoolChunk(db, journal, poolId, pool, chunk, now))) {
        for (const order of chunk)
          outcomes.set(order.transition.key, await resumeSettlement(db, order.transition.key));
        continue;
      }
      projected.push(...chunk);
    }
  });
  const projected = [...byPool.keys()].flatMap((poolId) => projectedByPool.get(poolId) ?? []);

  try {
    const inserts = await Promise.allSettled([
      insertFixedDocuments(
        productAdvertisingPayablesCollection(db),
        projected.map(({ transition }) => transition.projections[0].insert as Document)
      ),
      insertFixedDocuments(
        ledgerEntriesCollection<Document>(db),
        projected.map(({ transition }) => transition.projections[2].insert as Document)
      ),
    ]);
    const failed = inserts.find((insert) => insert.status === "rejected");
    if (failed) throw failed.reason;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await journal.bulkWrite(
      projected.map(({ transition }) => ({
        updateOne: {
          filter: { _id: transition.key },
          update: { $set: { status: "partial", error: message } },
        },
      })),
      { ordered: false }
    );
    for (const order of projected)
      outcomes.set(order.transition.key, {
        status: "partial",
        key: order.transition.key,
        appliedLegs: [0, 1],
        appliedProjections: [],
        newlyAppliedProjections: [],
        error: message,
      });
    return outcomes;
  }
  const receiptOps = projected.map(({ buyer, transition }) => {
    const projection = transition.projections[1];
    const revision = buyer.settlementProjectionRevision ?? 0;
    const receipt = { key: transition.key, index: 1, generation: revision + 1 };
    return {
      updateOne: {
        filter: {
          ...reviveObjectIds(projection.filter),
          pendingSettlementProjection: { $exists: false },
          settlementProjectionRevision: buyer.settlementProjectionRevision ?? { $exists: false },
        },
        update: {
          ...projection.update,
          $inc: { settlementProjectionRevision: 1 },
          $set: {
            ...(projection.update?.$set as Record<string, unknown> | undefined),
            pendingSettlementProjection: receipt,
          },
          $push: { settledKeys: { $each: [`${transition.key}#1`], $slice: -SETTLED_KEYS_CAP } },
        },
      },
    };
  });
  const receiptWrite = receiptOps.length
    ? await corporations.bulkWrite(receiptOps as never, { ordered: false })
    : { modifiedCount: 0 };
  const published = new Set<string>();
  if (receiptWrite.modifiedCount === receiptOps.length) {
    for (const order of projected) published.add(order.transition.key);
  } else {
    const rows = await corporations
      .find(
        {
          _id: { $in: projected.map((order) => order.buyer._id) },
          "pendingSettlementProjection.key": {
            $in: projected.map((order) => order.transition.key),
          },
        } as never,
        { projection: { pendingSettlementProjection: 1 } }
      )
      .toArray();
    for (const row of rows) {
      const receipt = (row as { pendingSettlementProjection?: { key?: string } })
        .pendingSettlementProjection;
      if (receipt?.key) published.add(receipt.key);
    }
  }
  const finished = projected.filter((order) => published.has(order.transition.key));
  if (finished.length) {
    const marked = await journal.bulkWrite(
      finished.map(({ transition }) => ({
        updateOne: {
          filter: { _id: transition.key, status: "applied", "legs.1.applied": true },
          update: {
            $set: {
              ...Object.fromEntries(
                [0, 1, 2].flatMap((index) => [
                  [`projections.${index}.applied`, true],
                  [`projections.${index}.appliedAt`, now],
                ])
              ),
              projectionsCompletedAt: now,
            },
          },
        },
      })),
      { ordered: false }
    );
    if (marked.modifiedCount === finished.length) {
      await corporations.bulkWrite(
        finished.map(({ buyer, transition }) => ({
          updateOne: {
            filter: { _id: buyer._id, "pendingSettlementProjection.key": transition.key },
            update: { $unset: { pendingSettlementProjection: "" } },
          },
        })) as never,
        { ordered: false }
      );
      for (const order of finished)
        outcomes.set(order.transition.key, {
          status: "applied",
          key: order.transition.key,
          appliedLegs: [0, 1],
          appliedProjections: [0, 1, 2],
          newlyAppliedProjections: [0, 1, 2],
        });
    }
  }
  for (const order of projected) {
    const key = order.transition.key;
    if (!outcomes.has(key)) outcomes.set(key, await resumeSettlement(db, key));
  }
  return outcomes;
}

interface ProductAdvertisingSettlementOptions {
  /** Stop after buyer settlement so clearing can run after both order passes. */
  skipClearing?: boolean;
  exchangeRatesByCurrency?: ReadonlyMap<CurrencyCode, number>;
  settlementQueue?: KeyedQueue;
}

export async function settleProductAdvertisingObligations(
  db: Db,
  corporationIds: readonly ObjectId[],
  currentTurn: number,
  family: ProductAdvertisingFamily = "media",
  options: ProductAdvertisingSettlementOptions = {}
): Promise<ObjectId[]> {
  const lock = options.settlementQueue ?? new KeyedQueue();
  const touched = new Map<string, ObjectId>();
  const touchCorporation = (id: string) => {
    if (!ObjectId.isValid(id)) return;
    const corporationId = new ObjectId(id);
    touched.set(corporationId.toHexString(), corporationId);
  };
  const definition = ADVERTISING_FAMILY[family];
  const obligationsField = definition.obligationsField;
  const receiptField = definition.receiptField;
  const rows =
    corporationIds.length === 0
      ? []
      : await corporationsCollection(db)
          .find(
            {
              _id: { $in: [...corporationIds] },
              $or: [
                { [`${obligationsField}.0`]: { $exists: true } },
                { [receiptField]: { $exists: true } },
              ],
            },
            {
              projection: {
                _id: 1,
                liquidCapital: 1,
                liquidCurrencyCode: 1,
                countryId: 1,
                operatingCashArrearsByCurrency: 1,
                moneyMoveRevision: 1,
                pendingMoneyMoveReceipt: 1,
                settlementProjectionRevision: 1,
                pendingSettlementProjection: 1,
                [obligationsField]: 1,
                [receiptField]: 1,
              },
            }
          )
          .toArray();
  const journal = bankMoneyMovesCollection<{ _id: string }>(db);

  const parsed = rows.map((row) => {
    const fields = row as unknown as Record<string, unknown>;
    const receipt = fields[receiptField] as
      { turn?: number; sellerCorporationIds?: string[] } | undefined;
    const obligations = Array.isArray(fields[obligationsField])
      ? (fields[obligationsField] as ProductAdvertisingObligation[])
      : [];
    const due = receipt ? [] : obligations.filter((obligation) => obligation.turn <= currentTurn);
    const keys = due.map((obligation) =>
      productAdvertisingSettlementKey(row._id.toHexString(), obligation, family)
    );
    return { row, receipt, due, keys };
  });

  // One read for every order's prior journal record instead of one per order.
  // A key this call has already handed to the journal is read live again, so a
  // repeated legacy order sees exactly what the per-order read used to see.
  const candidateKeys = parsed.flatMap((entry) => entry.keys);
  const witnessRates = options.exchangeRatesByCurrency
    ? Object.fromEntries(options.exchangeRatesByCurrency)
    : candidateKeys.length > 0
      ? await loadExchangeRatesMap(db)
      : {};
  const priorKeys = new Set(
    candidateKeys.length === 0
      ? []
      : (
          await journal.find({ _id: { $in: candidateKeys } }, { projection: { _id: 1 } }).toArray()
        ).map((record) => record._id)
  );
  const rejectedKeys = new Set<string>();
  const rejectedOrders = parsed.flatMap((entry) => {
    const witnessMatches = (obligation: ProductAdvertisingObligation) => {
      const witness = obligation.buyerDenomination;
      if (!witness) return false;
      return (
        witness.liquidCurrencyCodePresent === (entry.row.liquidCurrencyCode !== undefined) &&
        witness.liquidCurrencyCode === (entry.row.liquidCurrencyCode ?? null) &&
        witness.countryIdPresent === (entry.row.countryId !== undefined) &&
        witness.countryId === (entry.row.countryId ?? null)
      );
    };
    const rejected = entry.due.filter((obligation, index) => {
      const key = entry.keys[index];
      const refuse =
        !entry.receipt &&
        !priorKeys.has(key) &&
        ((entry.row.liquidCapital ?? 0) < obligation.buyerAmountLocal ||
          Object.values(entry.row.operatingCashArrearsByCurrency ?? {}).some(
            (amount) => amount > 0
          ) ||
          !witnessMatches(obligation));
      if (refuse) rejectedKeys.add(key);
      return refuse;
    });
    return rejected.map((order) => ({
      updateOne: {
        filter: { _id: entry.row._id },
        update: { $pull: { [obligationsField]: { projectId: order.projectId, turn: order.turn } } },
      },
    }));
  });
  if (rejectedOrders.length > 0) {
    await corporationsCollection(db).bulkWrite(rejectedOrders);
  }
  const currencies = new Set(
    parsed.flatMap((entry) =>
      entry.due.flatMap((order, index) =>
        !entry.receipt && !rejectedKeys.has(entry.keys[index]) && !priorKeys.has(entry.keys[index])
          ? [order.buyerCurrencyCode]
          : []
      )
    )
  );
  await Promise.all([...currencies].map((currency) => ensureClearingPool(db, family, currency)));
  const attemptedKeys = new Set<string>();
  const hasPrior = async (key: string) =>
    attemptedKeys.has(key)
      ? (await journal.findOne({ _id: key }, { projection: { _id: 1 } })) !== null
      : priorKeys.has(key);

  /** The frozen per-seller table of one order, keyed by its stage-1 move. */
  const allocationTable = (
    corporationId: ObjectId,
    obligation: ProductAdvertisingObligation
  ): { payableId: string; sellerAllocations: ProductAdvertisingPayableAllocation[] } => ({
    payableId: productAdvertisingSettlementKey(corporationId.toHexString(), obligation, family),
    sellerAllocations: obligation.sellerAllocations.map((seller) => ({
      corporationId: seller.corporationId,
      amountLocal: seller.amountLocal,
      currencyCode: seller.currencyCode,
      localPerAnchor: seller.localPerAnchor,
      denomination: seller.denomination!,
    })),
  });

  /** Drop an order the funded path will not settle, and the table quoted for it. */
  const discardOrder = async (
    corporationId: ObjectId,
    obligation: ProductAdvertisingObligation
  ): Promise<void> => {
    await Promise.all([
      corporationsCollection(db).updateOne(
        { _id: corporationId },
        {
          $pull: {
            [obligationsField]: {
              projectId: obligation.projectId,
              turn: obligation.turn,
            },
          } as Record<string, unknown>,
        }
      ),
      dropProductAdvertisingAllocations(db, [
        productAdvertisingSettlementKey(corporationId.toHexString(), obligation, family),
      ]),
    ]);
  };

  /**
   * The order each row will settle this pass, if any.
   *
   * A row whose first due order already owns a journal record resumes it
   * instead, and its table was written when that record was created, so such a
   * row pre-writes nothing. This mirrors the settle loop's own selection rule,
   * one order per row, and nothing it skips can be reached before the order it
   * names.
   */
  const preselected = new Map<string, string>();
  const preselectedTables: {
    payableId: string;
    sellerAllocations: ProductAdvertisingPayableAllocation[];
  }[] = [];
  for (const entry of parsed) {
    if (entry.receipt) continue;
    let chosen = -1;
    let resumes = false;
    for (let i = 0; i < entry.due.length; i += 1) {
      if (rejectedKeys.has(entry.keys[i])) continue;
      // A prior record resumes, and whether its row then reaches a new order
      // depends on that resume's outcome. Those rows write their own table.
      if (priorKeys.has(entry.keys[i])) {
        resumes = true;
        break;
      }
      const obligation = entry.due[i];
      if (
        obligation.buyerDenomination &&
        obligation.sellerAllocations.every((seller) => seller.denomination)
      ) {
        chosen = i;
        break;
      }
    }
    if (resumes || chosen < 0) continue;
    preselected.set(entry.row._id.toHexString(), entry.keys[chosen]);
    preselectedTables.push(allocationTable(entry.row._id, entry.due[chosen]));
  }
  // One write for the whole pass: every order's seller table lands before any
  // move claims its key, so a payable that exists always has one.
  await recordProductAdvertisingAllocations(db, family, currentTurn, preselectedTables);

  // Recover older pool deliveries before a fresh chunk can evict their stamps.
  const earlyResumed = new Map<string, Awaited<ReturnType<typeof resumeSettlement>>>();
  for (const entry of parsed) {
    if (entry.receipt) continue;
    const key = entry.keys.find((candidate) => !rejectedKeys.has(candidate));
    if (key && priorKeys.has(key)) {
      const obligation = entry.due[entry.keys.indexOf(key)];
      const keys = [
        `corporations:${entry.row._id.toHexString()}`,
        `pool:${clearingPoolId(family, obligation.buyerCurrencyCode)}`,
        ...obligation.sellerAllocations.map((seller) => `corporations:${seller.corporationId}`),
      ];
      earlyResumed.set(key, await lock.run(keys, () => resumeSettlement(db, key)));
    }
  }

  const batchOrders: BatchOrder[] = [];
  for (const entry of parsed) {
    const key = preselected.get(entry.row._id.toHexString());
    const index = entry.keys.indexOf(key ?? "");
    if (index < 0 || !key) continue;
    const buyer = entry.row as BatchBuyer;
    if (
      buyer.pendingMoneyMoveReceipt ||
      buyer.pendingSettlementProjection ||
      !Number.isSafeInteger(buyer.moneyMoveRevision ?? 0) ||
      !Number.isSafeInteger(buyer.settlementProjectionRevision ?? 0)
    )
      continue;
    batchOrders.push({
      buyer,
      transition: productAdvertisingTransition(entry.row._id, entry.due[index], family, {
        turn: currentTurn,
        rates: witnessRates,
      }),
    });
  }
  const batched = await lock.run(
    batchOrders.map(({ buyer }) => `corporations:${buyer._id.toHexString()}`),
    () => batchProductAdvertisingOrders(db, batchOrders)
  );

  // Each row settles only its own buyer's orders, in order, and returns the
  // corporations it touched; they are merged in row order afterwards so the
  // result is the same list the sequential loop produced.
  const settleRow = async ({ row, receipt, due }: (typeof parsed)[number]) => {
    const rowTouched: string[] = [];
    if (receipt) {
      rowTouched.push(row._id.toHexString());
      for (const sellerId of receipt.sellerCorporationIds ?? []) rowTouched.push(sellerId);
    }
    // A receipt is a one-slot handoff to product progression. Do not settle a
    // second order until the consumer acknowledges and removes that receipt.
    if (receipt) return rowTouched;
    const preselectedKey = preselected.get(row._id.toHexString());
    for (const obligation of due) {
      const key = productAdvertisingSettlementKey(row._id.toHexString(), obligation, family);
      if (rejectedKeys.has(key)) continue;
      const batchResult = batched.get(key) ?? earlyResumed.get(key);
      const prior = earlyResumed.has(key) || (batchResult ? false : await hasPrior(key));
      if (
        !prior &&
        (!obligation.buyerDenomination ||
          obligation.sellerAllocations.some((seller) => !seller.denomination))
      ) {
        await discardOrder(row._id, obligation);
        continue;
      }
      if (!prior) {
        // The pass pre-wrote the row's preselected order. Anything reached
        // after a resumed order (a refusal it pulled) writes its own table.
        if (key !== preselectedKey)
          await recordProductAdvertisingAllocations(db, family, currentTurn, [
            allocationTable(row._id, obligation),
          ]);
      }
      // An existing key resumes from its own journal record, whatever its
      // shape: pre-clearing records still pay their sellers directly.
      attemptedKeys.add(key);
      const result =
        batchResult ??
        (prior
          ? await resumeSettlement(db, key)
          : await settleTransition(
              db,
              productAdvertisingTransition(row._id, obligation, family, {
                turn: currentTurn,
                rates: witnessRates,
              })
            ));
      const moved =
        result.appliedLegs.length > 0 ||
        result.status === "applied" ||
        (result.status === "replayed" && !result.error);
      if (moved) {
        rowTouched.push(row._id.toHexString());
        if (prior) {
          for (const seller of obligation.sellerAllocations) rowTouched.push(seller.corporationId);
        }
      }
      if (result.status === "applied" || (result.status === "replayed" && !result.error)) {
        // A corporation can have legacy duplicate obligations. Publish at
        // most one receipt per handoff, leaving later orders and journals intact.
        break;
      } else if (result.status === "rejected" && result.appliedLegs.length === 0) {
        await discardOrder(row._id, obligation);
      } else {
        // Partial cash movement or a durable order in progress blocks later
        // obligations so their receipts cannot overtake this original order.
        break;
      }
    }
    return rowTouched;
  };

  // Orders of different buyers share no document except their currency's
  // clearing pool, whose credit legs need one writer at a time. Rows therefore
  // run in bounded lanes, serialized per buyer, per clearing pool and, for a
  // resumed order that may still pay sellers directly, per seller.
  const touchedByRow: string[][] = parsed.map(() => []);
  const work = parsed.map((entry, index) => {
    const lockKeys = [`corporations:${entry.row._id.toHexString()}`];
    entry.due.forEach((obligation, i) => {
      lockKeys.push(`pool:${clearingPoolId(family, obligation.buyerCurrencyCode)}`);
      if (!priorKeys.has(entry.keys[i])) return;
      for (const seller of obligation.sellerAllocations)
        lockKeys.push(`corporations:${seller.corporationId}`);
    });
    return { entry, index, lockKeys };
  });
  const poolKey = (entry: (typeof parsed)[number]) =>
    entry.due[0] ? clearingPoolId(family, entry.due[0].buyerCurrencyCode) : "";
  await runInLanes(
    interleaveByKey(work, ({ entry }) => poolKey(entry)),
    PRODUCT_ADVERTISING_LANES,
    async ({ entry, index, lockKeys }) => {
      touchedByRow[index] = await lock.run(lockKeys, () => settleRow(entry));
    }
  );
  for (const rowTouched of touchedByRow) for (const id of rowTouched) touchCorporation(id);
  // Stage 2 runs even when no order settled this call: payables a crash or a
  // deferred seller left owed are paid by the next clearing.
  if (!options.skipClearing) {
    for (const sellerId of await clearProductAdvertisingPayables(
      db,
      family,
      currentTurn,
      options.exchangeRatesByCurrency
    )) {
      touchCorporation(sellerId.toHexString());
    }
  }
  return [...touched.values()];
}

/** Preserve the media-specific call shape for existing turn and test callers. */
export async function settleMediaProductAdvertisingObligations(
  db: Db,
  corporationIds: readonly ObjectId[],
  currentTurn: number,
  options?: ProductAdvertisingSettlementOptions
): Promise<ObjectId[]> {
  return settleProductAdvertisingObligations(db, corporationIds, currentTurn, "media", options);
}
