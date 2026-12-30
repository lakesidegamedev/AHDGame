/**
 * Pass-wide prefetch for funded sovereign coupon settlement: one read per
 * budget-keyed concern instead of one per country lane. Decisions mirror the
 * per-budget path taken against the same prefetch: a claim loads when worth no
 * more than its budget's cash or already owned by a receipt; ready when every
 * payee doc exists under the frozen quote; a budget covering none of its queue
 * is skipped.
 */

import { decodeCouponSnapshots } from "@/lib/db/sectorSnapshot";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import type { Db } from "mongodb";
import {
  FROZEN_CLAIM_PROBE_PROJECTION,
  SOVEREIGN_COUPON_CLAIM_PROJECTION,
  freezeDueSovereignCouponClaimSet,
  insertClaimRecords,
  installGroupedReplaySupplements,
  loadCappedSettleableOpenSovereignCouponClaimRecords,
  loadCouponTargetReadiness,
  skipsSovereignCouponSettlement,
  sovereignCouponBudgetPriors,
  sovereignCouponClaimStore,
  sovereignCouponQueuedClaimIds,
  type CouponBatchCloseOp,
  type CouponBatchRecord,
  type CouponPayoutReceipt,
  type PreparedSovereignCouponSettlement,
  type SovereignCouponClaimProgress,
  type SovereignCouponClaimRecord,
  type SovereignCouponSettlementPrefetch,
} from "@/lib/banking/fundedSovereignCoupons";
import {
  SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS,
  sovereignCouponHasPlayerHolder,
  type SovereignCouponCorporationQuote,
} from "@/lib/banking/rules/sovereignCoupons";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

/**
 * Receipt-owned claim ids one settleable-queue read may inline. A healthy pass
 * carries none, since only a receipt the journal still owns is named here.
 */
const CLAIM_LOOKUP_IDS_PER_READ = 5_000;

/** One budget the Treasury phase can settle this turn. */
export interface SovereignCouponPassBudget {
  budget: Pick<
    FederalBudget,
    | "_id"
    | "countryId"
    | "treasuryCashLocal"
    | "sovereignCouponClaims"
    | "sovereignCouponFrozenThrough"
  >;
  /** Native units per anchor unit, as the phase prices this budget. */
  anchorRate: number;
  /** The budget's live coupon-bearing bonds, as the phase loaded them. */
  bonds: Bond[];
}

export interface SovereignCouponPassInput {
  turn: number;
  forexEnabled: boolean;
  corporateQuotes: ReadonlyMap<string, SovereignCouponCorporationQuote>;
  /** Pass-wide per-claim payouts still in the journal, if the caller read them. */
  priorPayouts?: ReadonlyArray<CouponPayoutReceipt>;
  prefetch: SovereignCouponSettlementPrefetch;
  /** Cash bounds the phase took its payee locks from, by budget id. */
  cashBounds: ReadonlyMap<string, number>;
  budgets: readonly SovereignCouponPassBudget[];
  /**
   * Oldest claims each budget loads this pass, on top of the claims owed to a
   * player and the ones a receipt owns (fiscal scale debt service split).
   * Omitted, every claim within the cash bound is loaded.
   */
  claimLoadLimit?: number;
  /** `gameConfig.sovereignCouponGroupedAccrualEnabled`; see `settleFundedSovereignCoupons`. */
  groupedAccrual?: boolean;
}

/**
 * Close the claim records every landed grouped receipt paid, in one write. The
 * receipts of different budgets own different claim records, so the writes are
 * independent; only the round trips are shared.
 */
export async function flushSovereignCouponBatchClose(
  db: Db,
  ops: readonly CouponBatchCloseOp[]
): Promise<void> {
  if (ops.length === 0) return;
  await sovereignCouponClaimStore(db).bulkWrite([...ops], { ordered: false });
}

/**
 * Drops settled claim history for completed budgets: the per-budget pass
 * prunes its own budget, a prepared pass prunes all completed budgets.
 */
export async function pruneSovereignCouponClaims(
  db: Db,
  budgetIds: readonly string[],
  turn: number
): Promise<void> {
  if (budgetIds.length === 0) return;
  await sovereignCouponClaimStore(db).deleteMany({
    budgetId: { $in: [...budgetIds] },
    settledTurn: { $lt: turn },
    pendingSettlementProjection: { $exists: false },
  });
}

/**
 * Prepare every budget's coupon settlement for one pass.
 *
 * Claims a prior receipt already owns are loaded whatever they are worth, so a
 * partially applied payout always resumes. A budget with no prefetched cash
 * fact keeps the per-budget path and is absent from the result.
 */
export async function loadSovereignCouponPass(
  db: Db,
  input: SovereignCouponPassInput
): Promise<Map<string, PreparedSovereignCouponSettlement>> {
  const claims = sovereignCouponClaimStore(db);
  const prepared = new Map<
    string,
    {
      budgetId: string;
      cashBound: number;
      priorMoves: CouponPayoutReceipt[];
      batches: CouponBatchRecord[];
      queuedClaimIds: Set<string>;
      fresh: SovereignCouponClaimRecord[];
      marks: Record<string, number>;
      parts: Map<string, FundedSovereignCouponClaim[]>;
      skipped: boolean;
    }
  >();

  for (const entry of input.budgets) {
    const budgetId = String(entry.budget._id);
    const prefetchedCash = input.prefetch.cashLocalByBudget.get(budgetId);
    if (prefetchedCash === undefined) continue;
    const locked = input.cashBounds.get(budgetId);
    // The payout loop still reads the authoritative cash; this bound only
    // decides which claims are worth loading and locking for.
    let cashBound = Math.max(0, prefetchedCash);
    if (locked !== undefined) cashBound = Math.min(cashBound, Math.max(0, locked));
    const priorMoves = sovereignCouponBudgetPriors(input.priorPayouts ?? [], {
      bonds: entry.bonds,
      frozenThrough: entry.budget.sovereignCouponFrozenThrough,
      budgetId,
    });
    const batches = [...(input.prefetch.batchesByBudget.get(budgetId) ?? [])];
    const {
      records: fresh,
      marks,
      parts,
    } = freezeDueSovereignCouponClaimSet({
      budgetId,
      bonds: entry.bonds,
      turn: input.turn,
      anchorRate: entry.anchorRate,
      forexEnabled: input.forexEnabled,
      corporateQuotes: input.corporateQuotes,
      frozenThrough: entry.budget.sovereignCouponFrozenThrough,
      knownClaims: new Map<string, FundedSovereignCouponClaim>(),
      grouped: input.groupedAccrual === true,
    });
    const skipped = skipsSovereignCouponSettlement({
      prefetchedCashLocal: prefetchedCash,
      cashBoundLocal: cashBound,
      smallestOpenAmountLocal: input.prefetch.smallestOpenClaimAmountByBudget.get(budgetId),
      smallestFreshAmountLocal: fresh.reduce(
        (min, row) => Math.min(min, row.claim.amountLocal),
        Infinity
      ),
      hasFreshPlayerClaim: fresh.some((row) => sovereignCouponHasPlayerHolder(row.claim)),
      hasReceiptClaim: (input.prefetch.receiptClaimIdsByBudget.get(budgetId)?.size ?? 0) > 0,
      hasBatch: batches.length > 0,
      hasLegacyClaim: (entry.budget.sovereignCouponClaims?.length ?? 0) > 0,
    });
    prepared.set(budgetId, {
      budgetId,
      cashBound,
      priorMoves,
      batches,
      queuedClaimIds: sovereignCouponQueuedClaimIds(priorMoves, batches),
      fresh,
      marks,
      parts,
      skipped,
    });
  }

  // One existence probe and one unordered insert for every budget's frozen
  // claims, then one guarded mark per budget that froze any. The record is
  // written before its mark, so a crash between them re-installs the same id.
  const frozen = [...prepared.values()].flatMap((plan) => plan.fresh);
  const savedById = new Map<string, SovereignCouponClaimRecord>();
  if (frozen.length) {
    const existing = await claims
      .find(
        { _id: { $in: frozen.map((row) => row._id) } },
        {
          projection: input.groupedAccrual
            ? FROZEN_CLAIM_PROBE_PROJECTION
            : SOVEREIGN_COUPON_CLAIM_PROJECTION,
        }
      )
      .toArray();
    for (const row of existing) savedById.set(row._id, row);
    await insertClaimRecords(
      db,
      frozen.filter((row) => !savedById.has(row._id))
    );
    // A grouped id a replay already wrote keeps its claim; any bond it lacks
    // gets a supplementary claim before the marks land.
    for (const plan of prepared.values())
      if (plan.parts.size > 0)
        plan.fresh.push(
          ...(await installGroupedReplaySupplements(db, plan.fresh, savedById, plan.parts))
        );
    const marks = [...prepared.values()].flatMap((plan) =>
      plan.fresh.length
        ? [
            {
              updateOne: {
                filter: { _id: plan.budgetId },
                update: { $max: plan.marks },
              },
            },
          ]
        : []
    );
    if (marks.length) await federalBudgetCollection(db).bulkWrite(marks);
  }

  // One keyed read for every budget's settleable queue. Each branch is the
  // single-budget filter the lane used to issue, so the result is the union of
  // the same documents; grouping them back by budget keeps book order.
  //
  // The receipt-owned ids are inlined, as they were per budget, so a world
  // whose journal still names every claim it ever paid would put them all in
  // one command. A group is split before that, which costs a read only once a
  // cohort really carries that many receipt-owned claims.
  const requests = [...prepared.values()].filter((plan) => !plan.skipped);
  const groups: Array<typeof requests> = [];
  let group: typeof requests = [];
  let groupIds = 0;
  for (const plan of requests) {
    if (group.length > 0 && groupIds + plan.queuedClaimIds.size > CLAIM_LOOKUP_IDS_PER_READ) {
      groups.push(group);
      group = [];
      groupIds = 0;
    }
    group.push(plan);
    groupIds += plan.queuedClaimIds.size;
  }
  if (group.length > 0) groups.push(group);

  const loadedByBudget = new Map<string, FundedSovereignCouponClaim[]>();
  const progressByBudget = new Map<string, Map<string, SovereignCouponClaimProgress>>();
  const recordProgress = (
    budgetId: string,
    row: { paidLocal?: number; paidScale?: number; claim: FundedSovereignCouponClaim }
  ) => {
    const paidLocal =
      typeof row.paidLocal === "number" && Number.isFinite(row.paidLocal) && row.paidLocal > 0
        ? row.paidLocal
        : 0;
    const paidScale =
      typeof row.paidScale === "number" && Number.isFinite(row.paidScale) && row.paidScale > 0
        ? row.paidScale
        : undefined;
    if (paidLocal > 0 || paidScale !== undefined) {
      const map = progressByBudget.get(budgetId) ?? new Map<string, SovereignCouponClaimProgress>();
      map.set(row.claim.id, { paidLocal, ...(paidScale !== undefined ? { paidScale } : {}) });
      progressByBudget.set(budgetId, map);
    }
  };
  if (input.claimLoadLimit !== undefined) {
    // Capped: two keyed reads per budget, run together, instead of one read
    // whose scaled bounds would pull every budget's whole backlog.
    const limit = input.claimLoadLimit;
    const loaded = await Promise.all(
      requests.map((plan) =>
        loadCappedSettleableOpenSovereignCouponClaimRecords(
          db,
          plan.budgetId,
          plan.cashBound,
          plan.queuedClaimIds,
          limit
        )
      )
    );
    requests.forEach((plan, index) => {
      const rows = loaded[index]!;
      loadedByBudget.set(
        plan.budgetId,
        rows.map((row) => row.claim)
      );
      for (const row of rows) recordProgress(plan.budgetId, row);
    });
  }
  for (const plans of input.claimLoadLimit === undefined ? groups : []) {
    const branches = plans.map((plan) => {
      const base = { budgetId: plan.budgetId, settledTurn: { $exists: false } };
      const selectors: Array<Record<string, unknown>> = [
        { "claim.amountLocal": { $lte: plan.cashBound } },
      ];
      if (plan.cashBound > 0) {
        selectors.push({
          "claim.holders.kind": { $in: [...SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS] },
        });
      }
      if (plan.queuedClaimIds.size > 0) {
        selectors.push({ _id: { $in: [...plan.queuedClaimIds] } });
      }
      return selectors.length === 1
        ? { ...base, ...selectors[0] }
        : { $and: [base, { $or: selectors }] };
    });
    // Sorting the find by due turn can make Mongo scan the whole open
    // backlog in book order to find a handful of affordable claims. Sort
    // the matched rows on a projected key so the cash, player-kind and receipt
    // indexes can narrow the read first. Keep the book position as the tie breaker.
    const rows = await claims
      .aggregate<Buffer>(
        [
          { $match: branches.length === 1 ? branches[0] : { $or: branches } },
          { $project: { ...SOVEREIGN_COUPON_CLAIM_PROJECTION, due: "$claim.dueTurn", order: 1 } },
          { $sort: { due: 1, order: 1 } },
          { $project: SOVEREIGN_COUPON_CLAIM_PROJECTION },
        ],
        { raw: true }
      )
      .toArray()
      .then(decodeCouponSnapshots);
    for (const row of rows) {
      const budgetId = String(row.budgetId);
      const list = loadedByBudget.get(budgetId) ?? [];
      list.push(row.claim);
      loadedByBudget.set(budgetId, list);
      recordProgress(budgetId, row);
    }
  }

  // One payee upsert and one existence read per collection for every claim the
  // pass will offer to the payout loop, frozen ones included.
  const readyClaims = requests.flatMap((plan) => [
    ...(loadedByBudget.get(plan.budgetId) ?? []),
    ...plan.fresh.flatMap((row) =>
      savedById.get(row._id)?.settledTurn !== undefined
        ? []
        : [savedById.get(row._id)?.claim ?? row.claim]
    ),
  ]);
  const readyClaimIds = await loadCouponTargetReadiness(db, readyClaims);

  const result = new Map<string, PreparedSovereignCouponSettlement>();
  for (const plan of prepared.values()) {
    const progress = progressByBudget.get(plan.budgetId);
    result.set(plan.budgetId, {
      cashBound: plan.cashBound,
      priorMoves: plan.priorMoves,
      batches: plan.batches,
      claims: loadedByBudget.get(plan.budgetId) ?? [],
      ...(progress ? { claimProgressById: progress } : {}),
      fresh: plan.fresh.map((record) => ({ record, saved: savedById.get(record._id) })),
      readyClaimIds: plan.skipped ? new Set<string>() : readyClaimIds,
      skipped: plan.skipped,
    });
  }
  return result;
}
