import { type Db } from "mongodb";
import { boundSession } from "@/lib/db/sessionDb";
import { substepMarker } from "@/lib/observability/phaseSubsteps";

import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";

import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

import { sovereignCouponClaimsCollection } from "@/lib/db/repositories/sovereignCouponClaims";

export interface SovereignCouponClaimRecord {
  /**
   * The claim id, `sovereign-coupon:<bondId>:<dueTurn>`. A grouped claim
   * (`sovereignCouponGroupedAccrualEnabled`) carries its group token in place
   * of the bond id.
   */
  _id: string;
  budgetId: string;
  /** Book position within the due turn, so claims settle in the order they were frozen. */
  order: number;
  claim: FundedSovereignCouponClaim;
  /**
   * Bonds whose coupon a grouped claim carries. Read only when a replayed
   * freeze finds the grouped id already installed; no settlement reads it.
   */
  bondIds?: string[];
  bondAmountsAnchor?: Array<{ bondId: string; amountAnchor: number }>;
  createdAt: Date;
  /** Set by the payout projection once the claim is paid in full. */
  settledTurn?: number;
  /** Cumulative local cash paid so far via partial paydowns on this claim. */
  paidLocal?: number;
  /** Turn of the most recent partial paydown (distinct from settledTurn). */
  lastPartialTurn?: number;
  /** Local cash paid in the most recent partial paydown. */
  lastPartialAmountLocal?: number;
  /** Local cash paid in the final installment that settled a partially-paid claim. */
  finalInstallmentLocal?: number;
  /** Written by the settlement journal while it publishes to this record; never set here. */
  pendingSettlementProjection?: unknown;
}

export const OPEN_CLAIM = { settledTurn: { $exists: false } };

export const SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX = {
  collection: "sovereignCouponClaims",
  keys: {
    budgetId: 1,
    settledTurn: 1,
    "claim.dueTurn": 1,
    order: 1,
    "claim.amountLocal": 1,
  },
  options: {
    name: "sovereignCouponClaims_budget_settled_due_amount",
    background: true,
  },
} as const;

export let claimIndexReady: Promise<unknown> | null = null;

/** The claim store, with its indexes ensured once per process. */
export function sovereignCouponClaimStore(db: Db) {
  const store = sovereignCouponClaimsCollection<SovereignCouponClaimRecord>(db);
  claimIndexReady ??= Promise.all([
    store.createIndex(
      { budgetId: 1, settledTurn: 1 },
      { name: "sovereignCouponClaims_budget_settled", background: true }
    ),
    // Serves the oldest-open-due-turn probe and the book-order sort without
    // fetching every claim document; the amount bound is checked on the
    // fetched candidates only.
    store.createIndex(
      { budgetId: 1, settledTurn: 1, "claim.dueTurn": 1, order: 1 },
      { name: "sovereignCouponClaims_budget_settled_due", background: true }
    ),
    // ESR index for capped open-claim loads: keeps dueTurn/order order while
    // filtering claim.amountLocal in the index without fetching skipped rows.
    store.createIndex(
      SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX.keys,
      SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX.options
    ),
    // The cash bound is the predicate that decides which claims a pass can act
    // on at all. In the index it is one range per budget instead of a fetch of
    // every open claim the budget owns.
    store.createIndex(
      { budgetId: 1, settledTurn: 1, "claim.amountLocal": 1 },
      { name: "sovereignCouponClaims_budget_settled_amount", background: true }
    ),
    // The grouped fallback bounds the scan to open entries. A missing
    // settledTurn still requires a document check even with this index.
    store.createIndex(
      { settledTurn: 1, budgetId: 1, "claim.dueTurn": 1, "claim.amountLocal": 1 },
      { name: "sovereignCouponClaims_open_queue", background: true }
    ),
    // Serves the per-holder arrears read (Financials tab, bank console): open
    // claims naming one corporation, including its bank prop book.
    store.createIndex(
      { "claim.holders.id": 1, settledTurn: 1 },
      { name: "sovereignCouponClaims_holder_settled", background: true }
    ),
    // Serves player-first settlement and partial paydowns on oversized player
    // arrears without scanning synthetic-only market claims.
    store.createIndex(
      { budgetId: 1, settledTurn: 1, "claim.holders.kind": 1 },
      { name: "sovereignCouponClaims_budget_settled_holder_kind", background: true }
    ),
  ]).catch((error) => {
    claimIndexReady = null;
    throw error;
  });
  return store;
}

/**
 * Per-budget coupon facts one Treasury phase reads before its settlement lanes
 * start. Each map is keyed by budget id and covers every budget the caller
 * passed to `loadSovereignCouponSettlementPrefetch`.
 */
export interface SovereignCouponSettlementPrefetch {
  /**
   * Budgets that still owe at least one stored claim.
   *
   * The same queue read supplies the two lower bounds for settlement.
   */
  budgetsWithOpenClaims: ReadonlySet<string>;
  /** Cash each budget held in the projected budget read the phase locks against. */
  cashLocalByBudget: ReadonlyMap<string, number>;
  /** Due turn of each budget's oldest open claim, legacy array claims included. */
  firstOpenDueTurnByBudget: ReadonlyMap<string, number>;
  /** Amount of each budget's smallest open claim, legacy array claims included. */
  smallestOpenClaimAmountByBudget: ReadonlyMap<string, number>;
  /** Grouped receipts that could own each budget's queued claims. */
  batchesByBudget: ReadonlyMap<string, readonly CouponBatchRecord[]>;
  /** Open claims a prior or grouped receipt still owns, by budget id. */
  receiptClaimIdsByBudget: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface OpenClaimBudgetSummaryRow {
  _id: string;
  firstDueTurn?: unknown;
  smallestAmountLocal?: unknown;
}

export const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const OPEN_COUPON_BOUNDS_CHUNK_SIZE = 50;
const RECEIPT_CLAIM_IDS_PER_QUERY = 5_000;

async function readOpenCouponBoundsChunk(
  claims: ReturnType<typeof sovereignCouponClaimStore>,
  chunk: string[]
): Promise<OpenClaimBudgetSummaryRow[]> {
  const probes = chunk.flatMap((budgetId) =>
    ["claim.dueTurn", "claim.amountLocal"].map((field) => [
      { $match: { budgetId, ...OPEN_CLAIM } },
      { $sort: { [field]: 1 } },
      { $limit: 1 },
    ])
  );
  // A null or missing field sorts first but $min skips it. Signal an
  // incomplete candidate with a nonfinite lower bound so the grouped
  // fallback below can still find the first non-null value.
  return claims
    .aggregate<OpenClaimBudgetSummaryRow>([
      ...probes[0],
      ...probes.slice(1).map((pipeline) => ({
        $unionWith: { coll: "sovereignCouponClaims", pipeline },
      })),
      {
        $group: {
          _id: "$budgetId",
          firstDueTurn: { $min: { $ifNull: ["$claim.dueTurn", Number.NEGATIVE_INFINITY] } },
          smallestAmountLocal: {
            $min: { $ifNull: ["$claim.amountLocal", Number.NEGATIVE_INFINITY] },
          },
        },
      },
    ])
    .toArray();
}

/** These bounds depend only on the stored queue, never on this turn's tax receipts. */
export async function readOpenCouponBounds(db: Db, budgetIds: string[]) {
  if (!budgetIds.length) return [];
  const claims = sovereignCouponClaimStore(db);
  const ids = [...new Set(budgetIds)];
  // Each budget has one index ordered by due turn and another by amount.
  // Read just the first open entry in each order, keeping each command capped
  // at 100 indexed probes. MongoDB does not allow $unionWith in a transaction.
  if (!boundSession(db)) {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += OPEN_COUPON_BOUNDS_CHUNK_SIZE) {
      chunks.push(ids.slice(i, i + OPEN_COUPON_BOUNDS_CHUNK_SIZE));
    }
    const bounds = (
      await Promise.all(chunks.map((chunk) => readOpenCouponBoundsChunk(claims, chunk)))
    ).flat();
    if (
      bounds.every((row) => finiteNumber(row.firstDueTurn) && finiteNumber(row.smallestAmountLocal))
    )
      return bounds;
  }
  return claims
    .aggregate<OpenClaimBudgetSummaryRow>([
      { $match: { ...OPEN_CLAIM, budgetId: { $in: ids } } },
      {
        $group: {
          _id: "$budgetId",
          firstDueTurn: { $min: "$claim.dueTurn" },
          smallestAmountLocal: { $min: "$claim.amountLocal" },
        },
      },
    ])
    .toArray();
}

/** Load queue bounds and receipt ownership before the per-budget settlement lanes. */
export async function loadSovereignCouponSettlementPrefetch(
  db: Db,
  input: {
    budgets: ReadonlyArray<
      Pick<FederalBudget, "_id" | "treasuryCashLocal" | "sovereignCouponClaims"> &
        Partial<Pick<FederalBudget, "countryId">>
    >;
    turn: number;
    receiptClaimIds: readonly string[];
    openingBounds?: Promise<OpenClaimBudgetSummaryRow[]>;
    resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
  }
): Promise<SovereignCouponSettlementPrefetch> {
  const steps = substepMarker();
  const budgetIds = input.budgets.map((budget) => String(budget._id));
  const summaryRows = await (input.openingBounds ?? readOpenCouponBounds(db, budgetIds));
  steps.mark("budgets.prepare.bounds");

  const budgetsWithOpenClaims = new Set<string>();
  const cashLocalByBudget = new Map<string, number>();
  const firstOpenDueTurnByBudget = new Map<string, number>();
  const smallestOpenClaimAmountByBudget = new Map<string, number>();
  for (const budget of input.budgets) {
    const resetTarget = input.resetTreasuryTargets?.get(String(budget.countryId ?? budget._id));
    const cash = resetTarget ? resetTarget.cashLocal : budget.treasuryCashLocal;
    cashLocalByBudget.set(String(budget._id), finiteNumber(cash) ? Math.max(0, cash) : 0);
  }
  for (const row of summaryRows) {
    const budgetId = String(row._id);
    budgetsWithOpenClaims.add(budgetId);
    if (finiteNumber(row.firstDueTurn)) firstOpenDueTurnByBudget.set(budgetId, row.firstDueTurn);
    if (finiteNumber(row.smallestAmountLocal))
      smallestOpenClaimAmountByBudget.set(budgetId, row.smallestAmountLocal);
  }
  // Legacy array claims land in the store when the budget settles, so the
  // prefetch has to answer for them as well.
  for (const budget of input.budgets) {
    const budgetId = String(budget._id);
    for (const claim of budget.sovereignCouponClaims ?? []) {
      const first = firstOpenDueTurnByBudget.get(budgetId);
      if (first === undefined || claim.dueTurn < first)
        firstOpenDueTurnByBudget.set(budgetId, claim.dueTurn);
      const smallest = smallestOpenClaimAmountByBudget.get(budgetId);
      if (smallest === undefined || claim.amountLocal < smallest)
        smallestOpenClaimAmountByBudget.set(budgetId, claim.amountLocal);
    }
  }
  // A landed batch can still own open claims if their close-out was interrupted.
  const minFirst = [...firstOpenDueTurnByBudget.values()].reduce(
    (first, dueTurn) => Math.min(first, dueTurn),
    input.turn
  );
  // A landed batch can only pay a claim on or after its due turn.
  // One country with old arrears must not pull in every other country's
  // completed history. Keep interrupted and legacy receipts independent of
  // the date windows, even for budgets without any stored claims.
  const windows = budgetIds.flatMap((budgetId) => {
    const first = firstOpenDueTurnByBudget.get(budgetId);
    if (first === undefined && !budgetsWithOpenClaims.has(budgetId)) return [];
    const prefix = `sovereign-coupon-batch:${budgetId}`;
    return [
      {
        _id: { $gte: `${prefix}:`, $lt: `${prefix};` },
        turn: { $gte: first ?? minFirst, $lte: input.turn },
      },
    ];
  });
  const kind = "sovereign_coupon_funded_batch_payout";
  const batchIdRange = {
    $gte: "sovereign-coupon-batch:",
    $lt: "sovereign-coupon-batch;",
  };
  let batchRows: CouponBatchRecord[] = [];
  if (budgetIds.length > 0) {
    const moves = bankMoneyMovesCollection<CouponBatchRecord>(db);
    const findOpts = { projection: BATCH_PROJECTION, batchSize: 2048 };
    // Split the 100+ branch $or into small indexed queries so Mongo picks
    // the partial coupon indexes per predicate instead of stalling in one
    // oversized OR plan or letting legacy turn:null rows poison it.
    const queries: Array<Promise<CouponBatchRecord[]>> = [];
    const windowChunkSize = 8;
    for (let i = 0; i < windows.length; i += windowChunkSize) {
      const chunk = windows.slice(i, i + windowChunkSize);
      queries.push(
        moves
          .find(chunk.length === 1 ? { kind, ...chunk[0] } : { kind, $or: chunk }, findOpts)
          .toArray()
      );
    }
    queries.push(
      moves.find({ kind, status: "partial" }, findOpts).toArray(),
      moves.find({ kind, projectionsCompletedAt: { $exists: false } }, findOpts).toArray(),
      moves.find({ status: { $in: ["open", "partial"] }, _id: batchIdRange }, findOpts).toArray(),
      moves.find({ turn: null, _id: batchIdRange }, findOpts).toArray()
    );
    const byId = new Map<string, CouponBatchRecord>();
    for (const rows of await Promise.all(queries)) {
      for (const row of rows) {
        if (!byId.has(row._id)) byId.set(row._id, row);
      }
    }
    batchRows = [...byId.values()];
  }
  steps.mark("budgets.prepare.batchRows");
  const budgetSet = new Set(budgetIds);
  const candidates = batchRows.flatMap((row) => {
    const budgetId = row._id.slice("sovereign-coupon-batch:".length, row._id.lastIndexOf(":"));
    if (!budgetSet.has(budgetId)) return [];
    const claimIds = String(row.event?.meta?.claimIds ?? "")
      .split(",")
      .filter(Boolean);
    return [{ row, budgetId, claimIds }];
  });
  const receiptIds = new Set(input.receiptClaimIds);
  const batchClaimIds = new Set(candidates.flatMap(({ claimIds }) => claimIds));
  const ids = [...new Set([...receiptIds, ...batchClaimIds])];
  const receiptRows: Array<{ _id: string; budgetId: string }> = [];
  if (ids.length > 0) {
    const store = sovereignCouponClaimStore(db);
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += RECEIPT_CLAIM_IDS_PER_QUERY) {
      chunks.push(ids.slice(i, i + RECEIPT_CLAIM_IDS_PER_QUERY));
    }
    const chunkResults = await Promise.all(
      chunks.map((chunk) =>
        store
          .find({ _id: { $in: chunk }, ...OPEN_CLAIM }, { projection: { _id: 1, budgetId: 1 } })
          .toArray()
      )
    );
    for (const rows of chunkResults) receiptRows.push(...rows);
  }
  steps.mark("budgets.prepare.receiptRows");
  const receiptClaimIdsByBudget = new Map<string, Set<string>>();
  const openBatchClaimIdsByBudget = new Map<string, Set<string>>();
  const indexClaim = (index: Map<string, Set<string>>, budgetId: string, id: string) => {
    const set = index.get(budgetId) ?? new Set<string>();
    set.add(id);
    index.set(budgetId, set);
  };
  for (const row of receiptRows) {
    const budgetId = String(row.budgetId);
    if (receiptIds.has(row._id)) indexClaim(receiptClaimIdsByBudget, budgetId, row._id);
    if (batchClaimIds.has(row._id)) indexClaim(openBatchClaimIdsByBudget, budgetId, row._id);
  }
  for (const budget of input.budgets)
    for (const claim of budget.sovereignCouponClaims ?? [])
      if (batchClaimIds.has(claim.id))
        indexClaim(openBatchClaimIdsByBudget, String(budget._id), claim.id);

  const batchesByBudget = new Map<string, CouponBatchRecord[]>();
  for (const { row, budgetId, claimIds } of candidates) {
    const unfinished = row.status === "partial" || row.projectionsCompletedAt === undefined;
    if (!unfinished && !claimIds.some((id) => openBatchClaimIdsByBudget.get(budgetId)?.has(id)))
      continue;
    const list = batchesByBudget.get(budgetId) ?? [];
    list.push(row);
    batchesByBudget.set(budgetId, list);
  }

  return {
    budgetsWithOpenClaims,
    cashLocalByBudget,
    firstOpenDueTurnByBudget,
    smallestOpenClaimAmountByBudget,
    batchesByBudget,
    receiptClaimIdsByBudget,
  };
}

export type CouponBatchRecord = {
  _id: string;
  status?: string;
  projectionsCompletedAt?: Date;
  projections?: { applied?: boolean }[];
  event?: { meta?: { claimIds?: unknown } };
};

export const BATCH_PROJECTION = {
  _id: 1,
  status: 1,
  projectionsCompletedAt: 1,
  "projections.applied": 1,
  "event.meta.claimIds": 1,
} as const;

/** Grouped receipt key: one per Treasury and attempt turn. */
export function couponBatchKey(budgetId: string, turn: number): string {
  return `sovereign-coupon-batch:${budgetId}:${turn}`;
}
