import { LOAN_QUOTE_INDEXES } from "./loanQuotes";
import { TURN_QUEUE_INDEXES } from "./turnQueues";
import { SUPPLY_CASH_PLAN_INDEX } from "@/lib/corporations/supplyExchange/planIndexes";
import { INCOME_TAX_INDEXES } from "@/lib/budget/incomeTaxIndexes";
import { BANKING_TURN_READ_INDEXES } from "@/lib/banking/turnReadIndexes";
import type { Db } from "mongodb";
import { ensureIndex } from "./helpers";
import { MONEY_MOVE_COLLECTION } from "@/lib/banking/moneyMove";
import { SOVEREIGN_COUPON_CLAIMS_COLLECTION } from "@/lib/banking/fundedSovereignCoupons";
import { POLITICAL_MEDIA_ORDER_INDEXES } from "@/lib/politicalMedia/indexes";
import {
  BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX,
  BANK_MONEY_MOVE_OPEN_INDEX,
  BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX,
  CORPORATIONS_RESOLUTION_CLAIMED_INDEX,
} from "@/lib/banking/bankMoneyMoveIndexes";

export const BANK_TREASURY_TRADES_INDEX = {
  collection: "bankTreasuryTrades",
  keys: { status: 1, createdAt: 1, _id: 1 },
  options: { name: "bankTreasuryTrades_status_createdAt_id", background: true },
} as const;

/**
 * Indexes for the banking money-movement claim records.
 *
 * `bankMoneyMoves` is both the idempotency ledger and the repair queue. Two
 * access patterns, and both are on the hot path in a way that is easy to miss:
 *
 *  - **By `_id`**, on every single money movement. That one is free, because
 *    the claim IS an `insertOne` on the key and `_id` is indexed by the server.
 *  - **By `status`**, to find moves that started and did not finish. That is
 *    the operator's only view of a hole in the books, and without an index it
 *    is a full scan of a collection that grows by several rows per bank per
 *    turn forever. A repair tool that gets slower the longer the world runs is
 *    a repair tool nobody opens.
 *
 * `kind` is in the compound index because the queue is filtered by flow type
 * (deposit flows, loan servicing, the resolution waterfall), and `createdAt`
 * because the queue is read oldest-first: the oldest unfinished move is the one
 * that has been wrong for longest.
 */
export async function seedBankingIndexes(db: Db, log: (msg: string) => void) {
  log("Banking money-move indexes:");
  for (const index of LOAN_QUOTE_INDEXES)
    await ensureIndex(db, index.collection, index.keys, index.options, log);
  for (const index of BANKING_TURN_READ_INDEXES) {
    await ensureIndex(
      db,
      index.collection,
      index.key,
      {
        name: index.name,
        ...("sparse" in index ? { sparse: index.sparse } : {}),
      },
      log
    );
  }
  await ensureIndex(
    db,
    "producerEconomyAccounts",
    { worldEpoch: 1, kind: 1, currency: 1 },
    { name: "producerEconomyAccounts_world_kind_currency", background: true },
    log
  );
  for (const index of INCOME_TAX_INDEXES)
    await ensureIndex(db, index.collection, index.keys, { name: index.name }, log);
  await ensureIndex(
    db,
    "producerEconomyTurns",
    { worldEpoch: 1, turn: -1 },
    { name: "producerEconomyTurns_world_turn", unique: true, background: true },
    log
  );

  await ensureIndex(
    db,
    MONEY_MOVE_COLLECTION,
    { status: 1, kind: 1, createdAt: 1 },
    { name: "bankMoneyMoves_status_kind_createdAt", background: true },
    log
  );
  await ensureIndex(
    db,
    BANK_MONEY_MOVE_OPEN_INDEX.collection,
    BANK_MONEY_MOVE_OPEN_INDEX.keys,
    BANK_MONEY_MOVE_OPEN_INDEX.options,
    log
  );
  await ensureIndex(
    db,
    BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.collection,
    BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.keys,
    BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX.options,
    log
  );

  // Settlement recovery and the LOC/arrears/coupon turn paths ask for "the
  // unfinished moves under this key prefix". Leading with status bounds that
  // to the small unfinished set and keeps `_id` in the same index, so the
  // prefix becomes one range instead of a walk of every move ever written
  // under it.
  await ensureIndex(
    db,
    MONEY_MOVE_COLLECTION,
    { status: 1, _id: 1 },
    { name: "bankMoneyMoves_status_id", background: true },
    log
  );

  // The recovery queue's applied-but-unprojected branch, read every banking
  // turn. The status index cannot narrow it; this makes it one null bound.
  await ensureIndex(
    db,
    BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX.collection,
    BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX.keys,
    BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX.options,
    log
  );

  await ensureIndex(
    db,
    MONEY_MOVE_COLLECTION,
    SUPPLY_CASH_PLAN_INDEX.keys,
    SUPPLY_CASH_PLAN_INDEX.options,
    log
  );

  for (const index of POLITICAL_MEDIA_ORDER_INDEXES) {
    await ensureIndex(db, MONEY_MOVE_COLLECTION, index.keys, index.options, log);
  }

  await ensureIndex(
    db,
    BANK_TREASURY_TRADES_INDEX.collection,
    BANK_TREASURY_TRADES_INDEX.keys,
    BANK_TREASURY_TRADES_INDEX.options,
    log
  );

  // Turn-scoped lookups: "what did this turn move", which is the first question
  // asked after a turn that produced a conservation warning.
  await ensureIndex(
    db,
    MONEY_MOVE_COLLECTION,
    { turn: -1 },
    { name: "bankMoneyMoves_turn_desc", background: true },
    log
  );

  await ensureIndex(
    db,
    MONEY_MOVE_COLLECTION,
    { turn: 1, kind: 1, status: 1 },
    { name: "bankMoneyMoves_turn_kind_status", background: true },
    log
  );

  for (const index of TURN_QUEUE_INDEXES)
    if (index.collection === MONEY_MOVE_COLLECTION)
      await ensureIndex(db, index.collection, index.keys, index.options, log);

  // Funded sovereign coupon claims: the Treasury phase reads each country's
  // unpaid claims every turn, and unfunded arrears grow by one claim per bond.
  await ensureIndex(
    db,
    SOVEREIGN_COUPON_CLAIMS_COLLECTION,
    { budgetId: 1, settledTurn: 1 },
    { name: "sovereignCouponClaims_budget_settled", background: true },
    log
  );

  // The Treasury phase groups the open queue once per turn: oldest due turn,
  // smallest claim, and which countries still owe one. Leading with
  // `settledTurn` lets that grouping walk only the open entries, covered by
  // the index instead of fetching every open claim document.
  await ensureIndex(
    db,
    SOVEREIGN_COUPON_CLAIMS_COLLECTION,
    { settledTurn: 1, budgetId: 1, "claim.dueTurn": 1, "claim.amountLocal": 1 },
    { name: "sovereignCouponClaims_open_queue", background: true },
    log
  );

  // The cash bound is what decides which claims a Treasury pass can act on.
  // Without it in the index, the bound is a filter applied after fetching every
  // open claim the budget owns, which on a long unpaid backlog is the whole
  // collection every turn.
  await ensureIndex(
    db,
    SOVEREIGN_COUPON_CLAIMS_COLLECTION,
    { budgetId: 1, settledTurn: 1, "claim.amountLocal": 1 },
    { name: "sovereignCouponClaims_budget_settled_amount", background: true },
    log
  );

  // Lets the Treasury pass find open player-bearing arrears (including
  // oversized claims eligible for partial paydowns) without scanning synthetic
  // market-pool claims.
  await ensureIndex(
    db,
    SOVEREIGN_COUPON_CLAIMS_COLLECTION,
    { budgetId: 1, settledTurn: 1, "claim.holders.kind": 1 },
    { name: "sovereignCouponClaims_budget_settled_holder_kind", background: true },
    log
  );

  // Charter-status lookups: the dead-bank loan servicer scans corporations for
  // failed/revoked charters every banking turn, and solvency/supervision passes
  // filter on active status. Sparse-ish in practice (most corporations have no
  // charter), so the index keeps that a handful of reads instead of a full
  // collection scan per turn.
  await ensureIndex(
    db,
    "corporations",
    { "bankCharter.status": 1 },
    { name: "corporations_bankCharter_status", background: true, sparse: true },
    log
  );
  await ensureIndex(
    db,
    CORPORATIONS_RESOLUTION_CLAIMED_INDEX.collection,
    CORPORATIONS_RESOLUTION_CLAIMED_INDEX.keys,
    CORPORATIONS_RESOLUTION_CLAIMED_INDEX.options,
    log
  );

  // One savings account per owner and currency is the core invariant, so it is
  // enforced as a unique index rather than trusted to callers.
  await ensureIndex(
    db,
    "savingsAccounts",
    { ownerType: 1, ownerId: 1, currency: 1 },
    { name: "savingsAccounts_owner_currency_unique", unique: true, background: true },
    log
  );
  await ensureIndex(
    db,
    "savingsAccounts",
    { holder: 1, currency: 1, status: 1 },
    { name: "savingsAccounts_holder_currency_status", background: true },
    log
  );

  log("Banking money-move indexes ensured");
}
