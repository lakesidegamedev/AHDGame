import {
  freezeDueSovereignCouponClaimSet,
  groupedRecords,
} from "@/lib/banking/frozenSovereignCouponClaims";
export { freezeDueSovereignCouponClaimSet } from "@/lib/banking/frozenSovereignCouponClaims";
export type {
  FreezeDueSovereignCouponInput,
  FrozenSovereignCouponClaimSet,
} from "@/lib/banking/frozenSovereignCouponClaims";
import {
  isDuplicateKeyError,
  batchPayoutTransition,
  loadCouponTargetReadiness,
} from "@/lib/banking/sovereignCouponBatchPayout";
export { loadCouponTargetReadiness } from "@/lib/banking/sovereignCouponBatchPayout";
import type {
  SovereignCouponClaimRecord,
  SovereignCouponSettlementPrefetch,
  CouponBatchRecord,
} from "@/lib/banking/sovereignCouponPrefetch";
import {
  OPEN_CLAIM,
  sovereignCouponClaimStore,
  BATCH_PROJECTION,
  couponBatchKey,
} from "@/lib/banking/sovereignCouponPrefetch";
export {
  sovereignCouponClaimStore,
  loadSovereignCouponSettlementPrefetch,
  couponBatchKey,
} from "@/lib/banking/sovereignCouponPrefetch";
export type {
  SovereignCouponClaimRecord,
  SovereignCouponSettlementPrefetch,
  CouponBatchRecord,
} from "@/lib/banking/sovereignCouponPrefetch";
import { createHash } from "node:crypto";
import { ObjectId, type Db, type Filter } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";

import {
  settleTransition,
  resumeSettlement,
  type SettlementResult,
} from "@/lib/banking/settlementJournal";

import { checkBalancedTransfer } from "@/lib/banking/rules/invariants";
import {
  SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS,
  planSovereignCouponInstallment,
  remainingSovereignCouponLocal,
  sovereignCouponGroupTokenPrefix,
  sovereignCouponHasPlayerHolder,
  sovereignCouponSettlementOrder,
  type SovereignCouponCorporationQuote,
} from "@/lib/banking/rules/sovereignCoupons";

/**
 * One document per frozen coupon claim. Claims used to live in an array on the
 * country's `federalBudget` document, which every unfunded turn grew by one
 * claim per sovereign bond. That made every whole-budget read heavier each turn
 * and put the document on course for the 16 MB limit. The claim, its id and its
 * frozen quotes are unchanged; only where it is kept moved.
 */

import { claimAtFiscalScale } from "@/lib/budget/rules/fiscalScale";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";

import { payoutTransition, type SovereignCouponPayoutInstallment } from "./sovereignCouponPayout";
import { preserveSovereignCouponPoolCash } from "./sovereignCouponPoolPrecision";
export { SOVEREIGN_COUPON_CLAIMS_COLLECTION } from "./sovereignCouponPayout";
import {
  loadCouponCashWitnessContext,
  loadCouponNppCurrencies,
  type CouponCashWitnessContext,
} from "./fundedCouponPayeeWitness";

/**
 * The claim fields a settlement reads.
 *
 * `order`, `createdAt` and the journal's publication marker are bookkeeping.
 * On a long arrears queue they are a measurable share of the bytes every pass
 * decodes, and nothing that settles a claim reads them.
 */
export const SOVEREIGN_COUPON_CLAIM_PROJECTION = {
  budgetId: 1,
  settledTurn: 1,
  paidLocal: 1,
  paidScale: 1,
  claim: 1,
} as const;

export interface SovereignCouponClaimProgress {
  paidLocal: number;
  paidScale?: number;
}

/** The install probe of a grouped freeze also reads which bonds a saved claim carries. */
export const FROZEN_CLAIM_PROBE_PROJECTION = {
  ...SOVEREIGN_COUPON_CLAIM_PROJECTION,
  bondIds: 1,
} as const;

/** Lock key of one frozen coupon holder, or null when it credits no document. */
function couponHolderKey(
  kind: FundedSovereignCouponClaim["holders"][number]["kind"],
  id: string | undefined,
  currencyCode: string
): string | null {
  if (kind === "publicFloat") return `bondMarketPools:${currencyCode}`;
  if (!id) return null;
  if (kind === "character") return `characters:${id}`;
  if (kind === "imperial") return `imperialCharacters:${id}`;
  if (kind === "corporation") return `corporations:${id}`;
  if (kind === "fund") return `indexFunds:${id}`;
  if (kind === "npp") return `npps:${id}`;
  return null;
}

/**
 * Lock keys for every document a coupon payout can credit, as
 * `<collection>:<id>`. Matches the credit legs built in payoutTransition.
 */
export function sovereignCouponHolderKeys(claim: FundedSovereignCouponClaim): string[] {
  return claim.holders.flatMap((holder) => {
    const key = couponHolderKey(holder.kind, holder.id, claim.currencyCode);
    return key ? [key] : [];
  });
}

/** One distinct `(budget, holder)` pair from the lock-key aggregation. */
interface SettleableHolderKeyRow {
  _id: {
    budgetId: string;
    currencyCode: string;
    kind: FundedSovereignCouponClaim["holders"][number]["kind"];
    holderId?: string | null;
  };
}

/**
 * Holder lock keys of the claims each budget can move money for this pass, by
 * budget id.
 *
 * These keys exist to order the payees a payout may credit, and the payout loop
 * only acts on what `loadSettleableOpenSovereignCouponClaims` returns: a claim
 * within the cash the budget holds, or one a journal receipt already owns.
 * Reading every open claim to build the keys moved the whole backlog every
 * turn to settle a small fraction of it, and a Treasury that can settle nothing
 * still held the locks of every payee in its backlog. Asking the server for the
 * same predicate and grouping it down to distinct keys keeps the claim
 * documents that cross the wire to the ones that can actually move.
 *
 * `cashLocalByBudget` must be the figure the settle step bounds by or larger;
 * the Treasury phase passes the `treasuryCashLocal` it loaded, which accrual
 * does not touch and bank claims can only reduce.
 */
export async function settleableSovereignCouponHolderKeys(
  db: Db,
  cashLocalByBudget: ReadonlyMap<string, number>,
  receiptClaimIds: readonly string[]
): Promise<Map<string, Set<string>>> {
  const branches: Array<Record<string, unknown>> = [];
  for (const [budgetId, cashLocal] of cashLocalByBudget) {
    const cap = Math.max(0, cashLocal);
    if (cap > 0) {
      branches.push({
        budgetId,
        $or: [
          { "claim.amountLocal": { $lte: cap } },
          { "claim.holders.kind": { $in: [...SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS] } },
        ],
      });
    } else {
      branches.push({ budgetId, "claim.amountLocal": { $lte: 0 } });
    }
  }
  // A claim a receipt already owns is loaded and resumed whatever it is worth.
  const receipts = [...new Set(receiptClaimIds)];
  if (receipts.length > 0)
    branches.push({ budgetId: { $in: [...cashLocalByBudget.keys()] }, _id: { $in: receipts } });
  if (!branches.length) return new Map();
  const rows = await sovereignCouponClaimStore(db)
    .aggregate<SettleableHolderKeyRow>([
      { $match: { settledTurn: { $exists: false }, $or: branches } },
      { $unwind: "$claim.holders" },
      {
        $group: {
          _id: {
            budgetId: "$budgetId",
            currencyCode: "$claim.currencyCode",
            kind: "$claim.holders.kind",
            holderId: "$claim.holders.id",
          },
        },
      },
    ])
    .toArray();
  const keys = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = couponHolderKey(row._id.kind, row._id.holderId ?? undefined, row._id.currencyCode);
    if (!key) continue;
    const set = keys.get(row._id.budgetId) ?? new Set<string>();
    set.add(key);
    keys.set(row._id.budgetId, set);
  }
  return keys;
}

/** Unpaid claim records for one budget, in book order. Legacy array claims are not included. */
async function loadOpenSovereignCouponClaimRecords(
  db: Db,
  budgetId: string
): Promise<SovereignCouponClaimRecord[]> {
  return sovereignCouponClaimStore(db)
    .find({ budgetId, ...OPEN_CLAIM }, { projection: SOVEREIGN_COUPON_CLAIM_PROJECTION })
    .sort({ "claim.dueTurn": 1, order: 1 })
    .toArray();
}

export type CouponPayoutReceipt = { _id: string; status: string; partial?: boolean };

function loadPartialCouponReceipts(db: Db) {
  return bankMoneyMovesCollection<CouponBatchRecord>(db)
    .find(
      { status: "partial", _id: { $regex: "^sovereign-coupon" } },
      { projection: { _id: 1, status: 1, "event.meta.claimIds": 1, "event.meta.partial": 1 } }
    )
    .toArray();
}

/** Find unfinished payouts and current-turn replays without scanning completed history. */
export async function loadSovereignCouponReceipts(db: Db, turn: number) {
  const [partial, applied] = await Promise.all([
    loadPartialCouponReceipts(db),
    // Each applied branch carries the predicate required by its index.
    bankMoneyMovesCollection<{
      _id: string;
      status: string;
      event?: { meta?: { partial?: boolean } };
    }>(db)
      .find(
        {
          $or: [
            {
              status: "applied",
              "projections.0": { $exists: true },
              projectionsCompletedAt: { $exists: false },
            },
            { kind: "sovereign_coupon_funded_payout", status: "applied", turn },
          ],
        },
        { projection: { _id: 1, status: 1, "event.meta.partial": 1 } }
      )
      .toArray(),
  ]);
  const priorPayouts = new Map<string, CouponPayoutReceipt>();
  for (const row of [...partial, ...applied]) {
    const key = String(row._id);
    if (row.status && key.startsWith("sovereign-coupon:"))
      priorPayouts.set(key, {
        _id: key,
        status: row.status,
        ...((row as { event?: { meta?: { partial?: boolean } } }).event?.meta?.partial === true
          ? { partial: true }
          : {}),
      });
  }
  return {
    priorPayouts: [...priorPayouts.values()],
    unfinishedBatchClaimIds: partial
      .filter((row) => String(row._id).startsWith("sovereign-coupon-batch:"))
      .flatMap(batchMembers),
  };
}

export async function loadSovereignCouponPriorPayouts(db: Db, turn: number) {
  return (await loadSovereignCouponReceipts(db, turn)).priorPayouts;
}

/**
 * Unpaid claims one budget can still act on this turn: every claim no larger
 * than the cash it holds, plus the ones a prior receipt or a grouped receipt
 * already owns (those must be resumed even when the cash snapshot cannot cover
 * them). The loop skips any other claim before it can move money, so loading
 * it would only decode bytes.
 */
async function loadSettleableOpenSovereignCouponClaimRecords(
  db: Db,
  budgetId: string,
  maxAmountLocal: number,
  alsoClaimIds: ReadonlySet<string>
): Promise<SovereignCouponClaimRecord[]> {
  const cap =
    typeof maxAmountLocal === "number" && Number.isFinite(maxAmountLocal)
      ? Math.max(0, maxAmountLocal)
      : 0;
  const ids = [...alsoClaimIds];
  const base = { budgetId, ...OPEN_CLAIM };
  const selectors: Array<Record<string, unknown>> = [{ "claim.amountLocal": { $lte: cap } }];
  if (cap > 0) {
    selectors.push({
      "claim.holders.kind": { $in: [...SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS] },
    });
  }
  if (ids.length > 0) selectors.push({ _id: { $in: ids } });
  const filter =
    selectors.length === 1 ? { ...base, ...selectors[0] } : { $and: [base, { $or: selectors }] };
  return sovereignCouponClaimStore(db)
    .find(filter, { projection: SOVEREIGN_COUPON_CLAIM_PROJECTION })
    .sort({ "claim.dueTurn": 1, order: 1 })
    .toArray();
}

export async function loadSettleableOpenSovereignCouponClaims(
  db: Db,
  budgetId: string,
  maxAmountLocal: number,
  alsoClaimIds: ReadonlySet<string>
): Promise<FundedSovereignCouponClaim[]> {
  return (
    await loadSettleableOpenSovereignCouponClaimRecords(db, budgetId, maxAmountLocal, alsoClaimIds)
  ).map((row) => row.claim);
}

async function loadCappedSettleableOpenSovereignCouponClaimRecords(
  db: Db,
  budgetId: string,
  maxAmountLocal: number,
  alsoClaimIds: ReadonlySet<string>,
  limit: number
): Promise<SovereignCouponClaimRecord[]> {
  const cap = Number.isFinite(maxAmountLocal) ? Math.max(0, maxAmountLocal) : 0;
  const base = { budgetId, ...OPEN_CLAIM };
  const ids = [...alsoClaimIds];
  const owed: Array<Record<string, unknown>> = [];
  if (cap > 0) {
    owed.push({
      "claim.holders.kind": { $in: [...SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS] },
    });
  }
  if (ids.length > 0) owed.push({ _id: { $in: ids } });
  const store = sovereignCouponClaimStore(db);
  const [oldest, named] = await Promise.all([
    store
      .find(
        { ...base, "claim.amountLocal": { $lte: cap } },
        { projection: SOVEREIGN_COUPON_CLAIM_PROJECTION }
      )
      .sort({ "claim.dueTurn": 1, order: 1 })
      .limit(Math.max(0, Math.trunc(limit)))
      .toArray(),
    owed.length > 0
      ? store
          .find({ $and: [base, { $or: owed }] }, { projection: SOVEREIGN_COUPON_CLAIM_PROJECTION })
          .toArray()
      : Promise.resolve([]),
  ]);
  const byId = new Map<string, SovereignCouponClaimRecord>();
  for (const row of [...oldest, ...named]) byId.set(row.claim.id, row);
  return [...byId.values()].sort((a, b) => a.claim.dueTurn - b.claim.dueTurn);
}

/**
 * The settleable claims of one budget with a per-turn cap: the `limit` oldest
 * claims within the bound, every open claim owed to a player when the budget
 * holds cash, and every claim a receipt already owns. Two keyed reads.
 */
export async function loadCappedSettleableOpenSovereignCouponClaims(
  db: Db,
  budgetId: string,
  maxAmountLocal: number,
  alsoClaimIds: ReadonlySet<string>,
  limit: number
): Promise<FundedSovereignCouponClaim[]> {
  return (
    await loadCappedSettleableOpenSovereignCouponClaimRecords(
      db,
      budgetId,
      maxAmountLocal,
      alsoClaimIds,
      limit
    )
  ).map((row) => row.claim);
}

export { loadCappedSettleableOpenSovereignCouponClaimRecords };

/** Due turn of the oldest unpaid claim, or null when the budget owes none. */
export async function firstOpenSovereignCouponDueTurn(
  db: Db,
  budgetId: string
): Promise<number | null> {
  const row = await sovereignCouponClaimStore(db).findOne(
    { budgetId, ...OPEN_CLAIM },
    {
      projection: { _id: 0, "claim.dueTurn": 1 },
      sort: { "claim.dueTurn": 1, order: 1 },
    }
  );
  const due = (row as { claim?: { dueTurn?: unknown } } | null)?.claim?.dueTurn;
  return typeof due === "number" && Number.isFinite(due) ? due : null;
}

/** Currency codes a public-float holder can be paid in, across every open claim. */
export async function openSovereignCouponPoolCurrencies(
  db: Db,
  budgetId: string
): Promise<string[]> {
  return sovereignCouponClaimStore(db).distinct("claim.currencyCode", {
    budgetId,
    ...OPEN_CLAIM,
    "claim.holders.kind": "publicFloat",
  });
}

/**
 * One budget's share of a pass-wide coupon preparation
 * (`loadSovereignCouponPass`). Everything the settlement would otherwise read
 * for itself before it moves money.
 */
export interface PreparedSovereignCouponSettlement {
  /** Cash bound the pass loaded this budget's claims against. */
  cashBound: number;
  /** Per-claim payouts this budget's own bonds can own. */
  priorMoves: CouponPayoutReceipt[];
  /** Grouped receipts that could own one of its queued claims. */
  batches: readonly CouponBatchRecord[];
  /** Claims this pass can act on, in book order. */
  claims: FundedSovereignCouponClaim[];
  /** Partial paydown progress for open claims that already received an installment. */
  claimProgressById?: ReadonlyMap<string, SovereignCouponClaimProgress>;
  /** Frozen claims the pass installed, with the record a replay wrote first. */
  fresh: Array<{ record: SovereignCouponClaimRecord; saved?: SovereignCouponClaimRecord }>;
  /** Claims whose every payee exists under its frozen quote. */
  readyClaimIds: ReadonlySet<string>;
  /** The pass decided this budget cannot move money this turn. */
  skipped: boolean;
}

/**
 * Insert claim records. Unordered, so a record a concurrent or replayed install
 * already wrote fails alone with a duplicate key and every other record lands.
 */
export async function insertClaimRecords(
  db: Db,
  records: SovereignCouponClaimRecord[]
): Promise<void> {
  if (!records.length) return;
  try {
    await sovereignCouponClaimStore(db).insertMany(records, { ordered: false });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }
}

async function findPriorPayouts(
  db: Db,
  claims: FundedSovereignCouponClaim[],
  turn?: number
): Promise<CouponPayoutReceipt[]> {
  if (!claims.length) return [];
  const rows = await bankMoneyMovesCollection<{
    _id: string;
    status: string;
    turn?: number;
    projectionsCompletedAt?: Date;
    event?: { meta?: { partial?: boolean } };
  }>(db)
    .find(
      {
        $or: claims.map((claim) => ({ _id: { $regex: `^${escapeRegex(claim.id)}:attempt:` } })),
        status: { $in: ["partial", "applied"] },
      },
      {
        projection: {
          _id: 1,
          status: 1,
          turn: 1,
          projectionsCompletedAt: 1,
          "event.meta.partial": 1,
        },
      }
    )
    .toArray();
  return rows
    .filter(
      (row) =>
        row.status === "partial" ||
        row.projectionsCompletedAt === undefined ||
        row.event?.meta?.partial !== true ||
        (turn !== undefined && row.turn === turn)
    )
    .map((row) => ({
      _id: row._id,
      status: row.status,
      ...(row.event?.meta?.partial === true ? { partial: true } : {}),
    }));
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The claim a journal attempt move belongs to. */
export const claimIdOfMove = (moveId: string) => moveId.slice(0, moveId.indexOf(":attempt:"));

/**
 * Every per-claim payout this budget's own bonds can own, out of the pass-wide
 * read. Bond ids come from this turn's live bonds and from the frozen-through
 * marks, which keep naming a bond after it matures while its claims are owed.
 */
export function sovereignCouponBudgetPriors(
  priorPayouts: ReadonlyArray<CouponPayoutReceipt>,
  input: { bonds: readonly Bond[]; frozenThrough?: Record<string, number>; budgetId?: string }
): CouponPayoutReceipt[] {
  const bondIds = new Set<string>();
  for (const bond of input.bonds) bondIds.add(bond._id.toHexString());
  for (const key of Object.keys(input.frozenThrough ?? {}))
    if (key.startsWith("b")) bondIds.add(key.slice(1));
  // A grouped claim names its budget in place of a bond.
  const groupPrefix =
    input.budgetId === undefined ? null : sovereignCouponGroupTokenPrefix(input.budgetId);
  return priorPayouts.filter((move) => {
    const token = move._id.slice("sovereign-coupon:".length).split(":")[0] ?? "";
    return bondIds.has(token) || (groupPrefix !== null && token.startsWith(groupPrefix));
  });
}

/** Claims a prior receipt or a grouped receipt already owns, for one budget. */
export function sovereignCouponQueuedClaimIds(
  priors: ReadonlyArray<{ _id: string; status: string }>,
  batches: readonly CouponBatchRecord[]
): Set<string> {
  const ids = new Set<string>();
  for (const batch of batches) for (const id of batchMembers(batch)) ids.add(id);
  for (const move of priors) ids.add(claimIdOfMove(move._id));
  return ids;
}

/**
 * A replayed grouped freeze whose id is already installed keeps the claim it
 * first wrote, as a per-bond replay does. A bond that claim does not carry
 * (the replay saw a bond the first freeze did not) is frozen into a
 * supplementary claim named after exactly those bonds, so no bond's coupon is
 * dropped and none is frozen twice. Returns the supplementary records, already
 * installed.
 */
export async function installGroupedReplaySupplements(
  db: Db,
  fresh: readonly SovereignCouponClaimRecord[],
  savedById: ReadonlyMap<string, SovereignCouponClaimRecord>,
  parts: ReadonlyMap<string, FundedSovereignCouponClaim[]>
): Promise<SovereignCouponClaimRecord[]> {
  const added: SovereignCouponClaimRecord[] = [];
  for (const record of fresh) {
    const saved = savedById.get(record._id);
    if (!saved || !record.bondIds) continue;
    const savedBonds = new Set(saved.bondIds ?? []);
    if (record.bondIds.every((id) => savedBonds.has(id))) continue;
    // Every part already written for this group and turn, supplements included.
    // A plain prefix keeps the _id index bounds; the supplement suffix is
    // matched here instead of in the pattern.
    const supplementId = new RegExp(`^${escapeRegex(record._id)}(:x[0-9a-f]+)?$`);
    const written = (
      await sovereignCouponClaimStore(db)
        .find({ _id: { $regex: `^${escapeRegex(record._id)}` } }, { projection: { bondIds: 1 } })
        .toArray()
    ).filter((row) => supplementId.test(String(row._id)));
    const covered = new Set(written.flatMap((row) => row.bondIds ?? []));
    const missing = (parts.get(record._id) ?? []).filter((claim) => !covered.has(claim.bondId));
    if (!missing.length) continue;
    const hash = createHash("sha256")
      .update(
        missing
          .map((claim) => claim.bondId)
          .sort()
          .join(",")
      )
      .digest("hex")
      .slice(0, 12);
    const supplement = groupedRecords(record.budgetId, missing, `:x${hash}`).records;
    await insertClaimRecords(db, supplement);
    added.push(...supplement);
  }
  return added;
}

/**
 * A budget whose cash bound is below its smallest open claim, that owns no
 * receipt-pinned claim and has no batch to resume settles nothing this pass:
 * every claim it could load is worth more than the cash it holds, so the
 * payout loop drops it before moving money. Skipping its claim load and
 * target-readiness work is the same answer for less work. A fresh claim that
 * could still fit under the bound keeps the full path, since only the
 * authoritative cash read can decide it.
 */
export function skipsSovereignCouponSettlement(input: {
  /** Cash the pass prefetch recorded, undefined when it had no entry. */
  prefetchedCashLocal: number | undefined;
  /** Cash bound the claim load and the payout loop settle against. */
  cashBoundLocal: number | undefined;
  /** Smallest open claim amount, legacy array claims included. */
  smallestOpenAmountLocal: number | undefined;
  smallestFreshAmountLocal: number;
  hasFreshPlayerClaim?: boolean;
  hasReceiptClaim: boolean;
  hasBatch: boolean;
  hasLegacyClaim: boolean;
}): boolean {
  if (input.prefetchedCashLocal === undefined) return false;
  if (input.cashBoundLocal === undefined) return false;
  if (input.hasLegacyClaim || input.hasBatch || input.hasReceiptClaim) return false;
  if (input.cashBoundLocal <= 0) return true;
  const smallestOpen = input.smallestOpenAmountLocal ?? Number.POSITIVE_INFINITY;
  // Positive cash with open claims or a fresh player claim may still fund a
  // partial paydown on an oversized player claim, so keep the pass active.
  if (Number.isFinite(smallestOpen) || input.hasFreshPlayerClaim === true) return false;
  return (
    smallestOpen > input.cashBoundLocal && input.smallestFreshAmountLocal > input.cashBoundLocal
  );
}

/**
 * Move a budget's legacy array claims into the claim store. A claim with a
 * partial or applied payout already in the journal stays in the array: its
 * frozen projection plan removes it from there, and moving it would leave that
 * plan pointing at nothing.
 */
async function migrateLegacyClaims(
  db: Db,
  budgetId: string,
  legacy: FundedSovereignCouponClaim[]
): Promise<FundedSovereignCouponClaim[]> {
  if (!legacy.length) return [];
  const priors = await findPriorPayouts(db, legacy);
  const pinned = new Set(priors.map((move) => claimIdOfMove(move._id)));
  const movable = legacy.filter((claim) => !pinned.has(claim.id));
  // A crash between the insert and the pull leaves a claim in both places; the
  // stored record wins and the pull below finishes the move.
  const stored = movable.length
    ? await sovereignCouponClaimStore(db)
        .find({ _id: { $in: movable.map((claim) => claim.id) } }, { projection: { _id: 1 } })
        .toArray()
    : [];
  const storedIds = new Set(stored.map((row) => row._id));
  await insertClaimRecords(
    db,
    movable.flatMap((claim, order) =>
      storedIds.has(claim.id)
        ? []
        : [{ _id: claim.id, budgetId, order, claim, createdAt: new Date() }]
    )
  );
  if (movable.length) {
    await federalBudgetCollection(db).updateOne(
      { _id: budgetId as FederalBudget["_id"] },
      { $pull: { sovereignCouponClaims: { id: { $in: movable.map((claim) => claim.id) } } } }
    );
  }
  return legacy.filter((claim) => pinned.has(claim.id));
}

/** Cash the Treasury currently holds in its own currency; missing reads as zero. */
async function readBudgetCash(
  db: Db,
  budgetId: unknown,
  resetTarget?: ResetTreasuryCashTarget
): Promise<number> {
  if (resetTarget) {
    const row = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db).findOne(
      resetTarget.filter,
      { projection: { cash: 1 } }
    );
    const value = row?.cash;
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
  }
  const row = await federalBudgetCollection(db).findOne(
    { _id: budgetId as never },
    { projection: { treasuryCashLocal: 1 } }
  );
  const value = (row as { treasuryCashLocal?: unknown } | null)?.treasuryCashLocal;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** Freeze due-turn holder quotes before attempts; funded payout is journaled as one balanced native-currency move. */
export async function settleFundedSovereignCoupons(
  db: Db,
  budget: Pick<
    FederalBudget,
    "_id" | "countryId" | "sovereignCouponClaims" | "sovereignCouponFrozenThrough"
  >,
  input: {
    turn: number;
    bonds: Bond[];
    anchorRate: number;
    forexEnabled: boolean;
    corporateQuotes: ReadonlyMap<string, SovereignCouponCorporationQuote>;
    cashWitness?: CouponCashWitnessContext;
    /** Opening cash when the caller made no intervening Treasury cash moves. */
    knownTreasuryCashLocal?: number;
    /**
     * Per-turn cache of every per-claim payout the journal still knows about
     * (`loadSovereignCouponPriorPayouts`). When supplied, the claim load is
     * bounded by the cash this budget holds plus the claims a prior or a
     * grouped receipt already owns. Omitted, the pass keeps the historical
     * load-every-open-claim behaviour.
     */
    priorPayouts?: ReadonlyArray<CouponPayoutReceipt>;
    /**
     * Cash figure the caller built this budget's payee locks from. The claim
     * load never reaches past it, so cash credited after the locks were taken
     * cannot pull in a claim whose payees are unlocked; it settles next turn.
     */
    lockedCashBoundLocal?: number;
    /**
     * Per-budget facts the caller read once for the whole phase
     * (`loadSovereignCouponSettlementPrefetch`). When supplied, the cash bound,
     * the oldest-open probes, the pool currencies and the grouped receipts come
     * from it instead of one read per budget, and a budget that cannot cover
     * any open claim skips its claim load and target-readiness work. Omitted,
     * every fact is read per budget as before.
     */
    prefetch?: SovereignCouponSettlementPrefetch;
    /**
     * This budget's share of a pass-wide preparation
     * (`loadSovereignCouponPass`): the claims it can act on, the frozen claims
     * the pass already installed and the payees whose targets exist. Supplied,
     * the settlement moves money only and none of the queue reads happen here.
     */
    prepared?: PreparedSovereignCouponSettlement;
    /**
     * This country's fiscal scale when the debt service split is on (fiscal
     * scale stage 3). Claims without a journaled attempt settle synthetic
     * holders at book times the scale and player holders at face, player
     * claims first. Omitted, every claim settles at book, oldest first.
     */
    fiscalScale?: number;
    /**
     * Oldest claims the per-budget load may read this turn, on top of player
     * and receipt-owned claims. Set with `fiscalScale`; omitted, no cap.
     */
    claimLoadLimit?: number;
    /**
     * `gameConfig.sovereignCouponGroupedAccrualEnabled`: freeze this turn's
     * coupons as one claim per currency and payee group instead of one per
     * bond. Claims already frozen settle the same either way.
     */
    groupedAccrual?: boolean;
    /** Active v2 Cabinet treasury target when coupon debits settle on `resetNationalTreasuries`. */
    resetTreasuryTarget?: ResetTreasuryCashTarget;
  }
): Promise<{ completed: boolean; batchClose?: CouponBatchCloseOp[] }> {
  const budgetId = String(budget._id);
  const pinnedLegacy = await migrateLegacyClaims(db, budgetId, budget.sovereignCouponClaims ?? []);
  const claimById = new Map<string, FundedSovereignCouponClaim>(
    pinnedLegacy.map((claim) => [claim.id, claim])
  );

  // The claim queue is bounded only by history: a Treasury that cannot cover
  // the oldest arrears still carries one claim per bond per unpaid turn. Read
  // what the queue can still act on this turn, not all of it.
  const prepared = input.prepared;
  let budgetPriors: CouponPayoutReceipt[] | undefined;
  let cashBound: number | undefined;
  let batches: CouponBatchRecord[] | undefined;
  let standalonePoolCurrencies: string[] | undefined;
  if (prepared) {
    budgetPriors = prepared.priorMoves;
    cashBound = prepared.cashBound;
    batches = [...prepared.batches];
  } else if (input.priorPayouts) {
    budgetPriors = sovereignCouponBudgetPriors(input.priorPayouts, {
      bonds: input.bonds,
      frozenThrough: budget.sovereignCouponFrozenThrough,
      budgetId,
    });
    // The cash figure is only a bound: the payout loop still reads the
    // authoritative cash and its guarded debit is the authority. A prefetched
    // phase reuses the cash it already loaded and locked against; without one
    // this read is what bounds the claim load.
    const prefetchedCash = input.prefetch?.cashLocalByBudget.get(budgetId);
    cashBound =
      prefetchedCash === undefined
        ? await readBudgetCash(db, budget._id, input.resetTreasuryTarget)
        : Math.max(0, prefetchedCash);
    if (input.lockedCashBoundLocal !== undefined)
      cashBound = Math.min(cashBound, Math.max(0, input.lockedCashBoundLocal));
    if (input.prefetch) {
      batches = [...(input.prefetch.batchesByBudget.get(budgetId) ?? [])];
    } else {
      const legacyFirst = pinnedLegacy.length
        ? Math.min(...pinnedLegacy.map((claim) => claim.dueTurn))
        : null;
      [batches, standalonePoolCurrencies] = await Promise.all([
        firstOpenSovereignCouponDueTurn(db, budgetId).then((storeFirst) =>
          loadCouponBatches(
            db,
            budgetId,
            Math.min(storeFirst ?? input.turn, legacyFirst ?? input.turn),
            input.turn
          )
        ),
        openSovereignCouponPoolCurrencies(db, budgetId),
      ]);
    }
  }

  // Only the per-budget load needs the receipt-owned claim ids; a prepared
  // pass already loaded them.
  const alsoClaimIds = new Set<string>();
  if (!prepared) {
    if (batches)
      for (const batch of batches) for (const id of batchMembers(batch)) alsoClaimIds.add(id);
    if (budgetPriors) for (const move of budgetPriors) alsoClaimIds.add(claimIdOfMove(move._id));
  }

  // This turn's claims. A prepared pass froze and installed them for every
  // budget at once before its lanes started; otherwise this budget installs
  // its own here.
  const frozenSet = prepared
    ? undefined
    : freezeDueSovereignCouponClaimSet({
        budgetId,
        bonds: input.bonds,
        turn: input.turn,
        anchorRate: input.anchorRate,
        forexEnabled: input.forexEnabled,
        corporateQuotes: input.corporateQuotes,
        frozenThrough: budget.sovereignCouponFrozenThrough,
        knownClaims: claimById,
        grouped: input.groupedAccrual === true,
      });
  const fresh: SovereignCouponClaimRecord[] = prepared
    ? prepared.fresh.map((row) => row.record)
    : frozenSet!.records;

  // A budget that can settle nothing this pass skips its claim load and
  // target-readiness work entirely, as the payee locks already do.
  const prefetch = input.prefetch;
  const skipSettlementWork = prepared
    ? prepared.skipped
    : skipsSovereignCouponSettlement({
        prefetchedCashLocal: prefetch?.cashLocalByBudget.get(budgetId),
        cashBoundLocal: cashBound,
        smallestOpenAmountLocal: prefetch?.smallestOpenClaimAmountByBudget.get(budgetId),
        smallestFreshAmountLocal: fresh.reduce(
          (min, row) => Math.min(min, row.claim.amountLocal),
          Infinity
        ),
        hasFreshPlayerClaim: fresh.some((row) => sovereignCouponHasPlayerHolder(row.claim)),
        hasReceiptClaim: (prefetch?.receiptClaimIdsByBudget.get(budgetId)?.size ?? 0) > 0,
        hasBatch: (batches?.length ?? 0) > 0,
        hasLegacyClaim: (budget.sovereignCouponClaims?.length ?? 0) > 0,
      });

  const claimProgressById = new Map<string, SovereignCouponClaimProgress>();
  const recordProgress = (
    row: Pick<SovereignCouponClaimRecord, "paidLocal" | "paidScale"> | undefined,
    id: string
  ) => {
    if (!row) return;
    const paidLocal =
      typeof row.paidLocal === "number" && Number.isFinite(row.paidLocal) && row.paidLocal > 0
        ? row.paidLocal
        : 0;
    const paidScale =
      typeof row.paidScale === "number" && Number.isFinite(row.paidScale) && row.paidScale > 0
        ? row.paidScale
        : undefined;
    if (paidLocal > 0 || paidScale !== undefined)
      claimProgressById.set(id, { paidLocal, ...(paidScale !== undefined ? { paidScale } : {}) });
  };
  if (prepared) {
    for (const claim of prepared.claims) claimById.set(claim.id, claim);
    for (const [id, progress] of prepared.claimProgressById ?? [])
      claimProgressById.set(id, progress);
  } else if (!skipSettlementWork) {
    const loadedRecords =
      cashBound !== undefined
        ? input.claimLoadLimit !== undefined
          ? await loadCappedSettleableOpenSovereignCouponClaimRecords(
              db,
              budgetId,
              cashBound,
              alsoClaimIds,
              input.claimLoadLimit
            )
          : await loadSettleableOpenSovereignCouponClaimRecords(
              db,
              budgetId,
              cashBound,
              alsoClaimIds
            )
        : await loadOpenSovereignCouponClaimRecords(db, budgetId);
    for (const row of loadedRecords) {
      claimById.set(row.claim.id, row.claim);
      recordProgress(row, row.claim.id);
    }
  }

  if (prepared) {
    // The pass installed these before any lane started; its probe already
    // answered which of them a replay had written first.
    for (const row of prepared.fresh) {
      if (row.saved?.settledTurn !== undefined) continue;
      claimById.set(row.record._id, row.saved?.claim ?? row.record.claim);
      recordProgress(row.saved, row.record._id);
    }
  } else if (fresh.length) {
    // A replayed install keeps the claim frozen the first time, and a claim
    // already paid stays paid.
    const existing = await sovereignCouponClaimStore(db)
      .find(
        { _id: { $in: fresh.map((row) => row._id) } },
        {
          projection: input.groupedAccrual
            ? FROZEN_CLAIM_PROBE_PROJECTION
            : SOVEREIGN_COUPON_CLAIM_PROJECTION,
        }
      )
      .toArray();
    const existingById = new Map(existing.map((row) => [row._id, row]));
    await insertClaimRecords(
      db,
      fresh.filter((row) => !existingById.has(row._id))
    );
    if (frozenSet!.parts.size > 0)
      fresh.push(
        ...(await installGroupedReplaySupplements(db, fresh, existingById, frozenSet!.parts))
      );
    await federalBudgetCollection(db).updateOne({ _id: budget._id }, { $max: frozenSet!.marks });
    for (const row of fresh) {
      const saved = existingById.get(row._id);
      if (saved?.settledTurn !== undefined) continue;
      claimById.set(row._id, saved?.claim ?? row.claim);
      recordProgress(saved, row._id);
    }
  }

  const claims = [...claimById.values()].sort((a, b) => a.dueTurn - b.dueTurn);
  const claimIds = new Set(claims.map((claim) => claim.id));
  const priorMoves = budgetPriors
    ? budgetPriors.filter((move) => claimIds.has(claimIdOfMove(move._id)))
    : await findPriorPayouts(db, claims, input.turn);
  const targetReadyClaimIds = prepared
    ? prepared.readyClaimIds
    : skipSettlementWork
      ? new Set<string>()
      : await loadCouponTargetReadiness(db, claims, standalonePoolCurrencies);
  // Claims a grouped receipt already owns settle only through that receipt.
  // Only a receipt whose every leg and projection landed closes its members;
  // one refused on resume moved no cash and leaves them owed.
  batches ??= await loadCouponBatches(
    db,
    budgetId,
    claims.length ? Math.min(...claims.map((claim) => claim.dueTurn)) : null,
    input.turn
  );
  const landed: CouponBatchRecord[] = [];
  const batched = new Set<string>();
  let resumedAnyBatch = false;
  for (const batch of batches) {
    if (batch.status === "rejected") continue;
    if (!batchSettled(batch)) {
      resumedAnyBatch = true;
      const resumed = await resumeSettlement(db, batch._id);
      if (resumed.status === "partial") return { completed: false };
      if (!settlementLanded(resumed)) continue;
    }
    landed.push(batch);
    for (const id of batchMembers(batch)) batched.add(id);
  }
  const batchClose = couponBatchCloseOps(
    budgetId,
    landed,
    claims.filter((claim) => batched.has(claim.id))
  );
  if (prepared) {
    // A pass-wide caller writes every budget's close-out in one command.
  } else if (batchClose.length) {
    await sovereignCouponClaimStore(db).bulkWrite(batchClose, { ordered: false });
  }

  // Unpaid claims stay queued, so an unfunded Treasury carries one claim per
  // bond per turn of arrears. Attempting each through the journal writes a
  // rejected receipt and a failed guarded debit for every one of them, which
  // grows the phase without bound. Skip claims this snapshot of cash cannot
  // cover. The guarded debit remains the authority: a stale snapshot only
  // defers a claim one turn or lets the guard reject it as before. Read after
  // resumed batches, so their landed debits are not offered again.
  let fundableCash = 0;
  if (claims.length && !skipSettlementWork) {
    const value =
      input.knownTreasuryCashLocal !== undefined && !resumedAnyBatch && priorMoves.length === 0
        ? input.knownTreasuryCashLocal
        : await readBudgetCash(db, budget._id, input.resetTreasuryTarget);
    fundableCash = typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  // At most one grouped receipt per Treasury and turn, holding at most
  // MAX_BATCH_CLAIMS claims. A claim that could join a batch but finds this
  // turn's batch already written or full stays owed for the next turn's batch,
  // so a replayed turn never falls back to one journal receipt per claim.
  const batchOpen = !batches.some((batch) => batch._id === couponBatchKey(budgetId, input.turn));
  const grouped: FundedSovereignCouponClaim[] = [];
  // Player-money claims always settle ahead of synthetic-only claims so a
  // cash-tight Treasury pays real holders before bouncing pool cash back into
  // the synthetic bond pool. Under the debt service split, claims without a
  // prior attempt are also priced at the country's fiscal scale.
  const hasAttempt = (claim: FundedSovereignCouponClaim) =>
    priorMoves.some(
      (move) =>
        move._id.startsWith(`${claim.id}:attempt:`) &&
        (move.status === "partial" || move.status === "applied")
    );
  const ordered = sovereignCouponSettlementOrder(claims);
  const payable =
    input.fiscalScale === undefined
      ? ordered
      : ordered.map((claim) =>
          hasAttempt(claim)
            ? claim
            : claimAtFiscalScale(
                claim,
                claimProgressById.get(claim.id)?.paidScale ?? input.fiscalScale
              )
        );
  let cashWitness = input.cashWitness;
  const checkedNpps = new Set<string>();
  const witnessForPayment = async (claims: readonly FundedSovereignCouponClaim[]) => {
    const nppIds = [
      ...new Set(
        claims.flatMap(({ holders }) =>
          holders.flatMap(({ kind, id }) =>
            kind === "npp" &&
            id &&
            ObjectId.isValid(id) &&
            !checkedNpps.has(id) &&
            !cashWitness?.nppCurrencies.has(id)
              ? [id]
              : []
          )
        )
      ),
    ];
    const ids = nppIds.map((id) => new ObjectId(id));
    if (!cashWitness) cashWitness = await loadCouponCashWitnessContext(db, undefined, ids);
    else if (ids.length) {
      const currencies = await loadCouponNppCurrencies(db, ids);
      cashWitness = {
        ...cashWitness,
        nppCurrencies: new Map([...cashWitness.nppCurrencies, ...currencies]),
      };
    }
    for (const id of nppIds) checkedNpps.add(id);
    return cashWitness;
  };
  const settleClaim = async (
    claim: FundedSovereignCouponClaim,
    attempt: number,
    installment?: SovereignCouponPayoutInstallment
  ) => {
    const witness = await witnessForPayment([claim]);
    const payout = payoutTransition(
      claim,
      budgetId,
      attempt,
      input.anchorRate,
      witness,
      input.resetTreasuryTarget,
      installment
    );
    return settleTransition(
      db,
      await preserveSovereignCouponPoolCash(db, payout, witness.bondPoolBalances)
    );
  };
  let playerArrearsUnpaid = false;
  let deferredPartial:
    | {
        claim: FundedSovereignCouponClaim;
        alreadyPaidLocal: number;
        attempt: number;
        paidScale?: number;
      }
    | undefined;
  for (const claim of payable) {
    if (batched.has(claim.id)) continue;
    const attempt = Math.max(input.turn, claim.dueTurn);
    const prior =
      priorMoves.find(
        (move) => move._id.startsWith(`${claim.id}:attempt:`) && move.status === "partial"
      ) ??
      priorMoves.find(
        (move) => move._id.startsWith(`${claim.id}:attempt:`) && move.status === "applied"
      );
    const isPlayerClaim = sovereignCouponHasPlayerHolder(claim);
    if (prior) {
      const result = await resumeSettlement(db, prior._id);
      if (result.status === "partial")
        return prepared ? { completed: false, batchClose } : { completed: false };
      if (isPlayerClaim && prior.partial) playerArrearsUnpaid = true;
      continue;
    }
    if (!targetReadyClaimIds.has(claim.id)) continue;
    if (!isPlayerClaim && playerArrearsUnpaid) break;

    const progress = claimProgressById.get(claim.id);
    const alreadyPaidLocal = progress?.paidLocal ?? 0;
    const remainingLocal = remainingSovereignCouponLocal(claim, alreadyPaidLocal);
    if (!(remainingLocal > 0)) continue;

    if (!isPlayerClaim) {
      if (remainingLocal > fundableCash) continue;
      if (
        isBatchable(
          claim,
          budgetId,
          attempt,
          prepared !== undefined || input.fiscalScale !== undefined
        ) &&
        claim.currencyCode === (grouped[0]?.currencyCode ?? claim.currencyCode)
      ) {
        if (batchOpen && grouped.length < MAX_BATCH_CLAIMS) {
          grouped.push(claim);
          fundableCash -= claim.amountLocal;
        }
        continue;
      }
      const result = await settleClaim(claim, attempt);
      if (result.status === "partial")
        return prepared ? { completed: false, batchClose } : { completed: false };
      if (result.status === "applied") fundableCash -= claim.amountLocal;
      continue;
    }

    // Player-bearing claim: full payoff when cash covers it cleanly, otherwise
    // apply available cash toward the oldest unpaid player claim via a pro-rata
    // partial paydown and stop synthetic claims from jumping ahead of arrears.
    if (alreadyPaidLocal === 0 && claim.amountLocal <= fundableCash) {
      if (
        isBatchable(
          claim,
          budgetId,
          attempt,
          prepared !== undefined || input.fiscalScale !== undefined
        ) &&
        claim.currencyCode === (grouped[0]?.currencyCode ?? claim.currencyCode)
      ) {
        if (batchOpen && grouped.length < MAX_BATCH_CLAIMS) {
          grouped.push(claim);
          fundableCash -= claim.amountLocal;
        }
        continue;
      }
      const result = await settleClaim(claim, attempt);
      if (result.status === "partial")
        return prepared ? { completed: false, batchClose } : { completed: false };
      if (result.status === "applied") fundableCash -= claim.amountLocal;
      else playerArrearsUnpaid = true;
      continue;
    }

    const paidScale = progress?.paidScale ?? input.fiscalScale;
    const plan = planSovereignCouponInstallment({
      claim,
      alreadyPaidLocal,
      availableCashLocal: fundableCash,
      allowPartial: true,
    });
    if (!plan) {
      playerArrearsUnpaid = true;
      continue;
    }
    if (plan.isPartial) {
      playerArrearsUnpaid = true;
      if (!deferredPartial) {
        deferredPartial = { claim, alreadyPaidLocal, attempt, paidScale };
        fundableCash -= plan.installment.amountLocal;
      }
      continue;
    }
    // Final payoff of a partially paid player claim. When no batch has queued
    // claims ahead of it, settle immediately so later full claims can still
    // batch in the same pass; otherwise defer until after the batch.
    if (grouped.length > 0) {
      if (!deferredPartial) {
        deferredPartial = { claim, alreadyPaidLocal, attempt, paidScale };
        fundableCash -= plan.installment.amountLocal;
      }
      continue;
    }
    const result = await settleClaim(plan.installment, attempt, {
      alreadyPaidLocal,
      paidLocalAfter: plan.paidLocalAfter,
      completesClaim: true,
      ...(paidScale !== undefined ? { paidScale } : {}),
    });
    if (result.status === "partial")
      return prepared ? { completed: false, batchClose } : { completed: false };
    if (result.status === "applied") fundableCash -= plan.installment.amountLocal;
    else playerArrearsUnpaid = true;
  }
  let groupedSucceeded = true;
  if (grouped.length) {
    const witness = await witnessForPayment(grouped);
    const transition = batchPayoutTransition(
      grouped,
      budgetId,
      input.turn,
      input.anchorRate,
      witness,
      undefined,
      input.resetTreasuryTarget
    );
    const result = await settleTransition(
      db,
      await preserveSovereignCouponPoolCash(db, transition, witness.bondPoolBalances)
    );
    if (result.status === "partial")
      return prepared ? { completed: false, batchClose } : { completed: false };
    if (settlementLanded(result)) {
      // A replay keeps the membership the receipt was first written with.
      const saved =
        result.status === "applied"
          ? { _id: transition.key, event: { meta: { claimIds: transition.event.meta?.claimIds } } }
          : await bankMoneyMovesCollection<CouponBatchRecord>(db).findOne(
              { _id: transition.key },
              { projection: BATCH_PROJECTION }
            );
      if (saved && (result.status === "applied" || batchSettled(saved))) {
        if (prepared) batchClose.push(...couponBatchCloseOps(budgetId, [saved], grouped));
        else await markBatchMembersSettled(db, budgetId, [saved], grouped);
      }
    } else {
      groupedSucceeded = false;
    }
    // A rejected batch moved no cash, and a replay another attempt still owns
    // has not finished; either way its claims stay queued for the next turn.
  }
  if (deferredPartial && groupedSucceeded) {
    const liveCash = await readBudgetCash(db, budget._id, input.resetTreasuryTarget);
    const plan = planSovereignCouponInstallment({
      claim: deferredPartial.claim,
      alreadyPaidLocal: deferredPartial.alreadyPaidLocal,
      availableCashLocal: liveCash,
      allowPartial: true,
    });
    if (plan) {
      const result = await settleClaim(plan.installment, deferredPartial.attempt, {
        alreadyPaidLocal: deferredPartial.alreadyPaidLocal,
        paidLocalAfter: plan.paidLocalAfter,
        completesClaim: plan.completesClaim,
        ...(deferredPartial.paidScale !== undefined
          ? { paidScale: deferredPartial.paidScale }
          : {}),
      });
      if (result.status === "partial")
        return prepared ? { completed: false, batchClose } : { completed: false };
    }
  }

  // Paid records are only history once their receipt is acknowledged; keep
  // anything a journal may still publish to.
  // A pass-wide caller prunes every completed budget in one write; the
  // per-budget path keeps its own prune here.
  if (!prepared) {
    await sovereignCouponClaimStore(db).deleteMany({
      budgetId,
      settledTurn: { $lt: input.turn },
      pendingSettlementProjection: { $exists: false },
    });
  }
  return prepared ? { completed: true, batchClose } : { completed: true };
}

const batchTurn = (batch: CouponBatchRecord) =>
  Number(batch._id.slice(batch._id.lastIndexOf(":") + 1));

/**
 * Every leg and projection of the receipt landed. A batch with no pool credit
 * carries no projection, and the journal stamps completion only on a receipt
 * that published projections.
 */
const batchSettled = (batch: CouponBatchRecord) =>
  batch.status === "applied" &&
  (batch.projectionsCompletedAt !== undefined || (batch.projections?.length ?? 0) === 0);

/**
 * The settlement delivered its money and projections. A replay carrying an
 * error is a key another attempt owns and has not finished.
 */
const settlementLanded = (result: SettlementResult) =>
  result.status === "applied" || (result.status === "replayed" && !result.error);

const batchMembers = (batch: CouponBatchRecord): string[] =>
  String(batch.event?.meta?.claimIds ?? "")
    .split(",")
    .filter(Boolean);

/**
 * Every grouped receipt that could own a queued claim. A batch is attempted on
 * or after the due turn of each claim it holds, so the exact keys from the
 * oldest open due turn through this turn cover them all without a prefix scan.
 */
async function loadCouponBatches(
  db: Db,
  budgetId: string,
  first: number | null,
  turn: number
): Promise<CouponBatchRecord[]> {
  if (first === null) return [];
  const keys: string[] = [];
  for (let t = first; t <= turn; t++) keys.push(couponBatchKey(budgetId, t));
  return bankMoneyMovesCollection<CouponBatchRecord>(db)
    .find({ _id: { $in: keys } }, { projection: BATCH_PROJECTION })
    .toArray();
}

/**
 * Claims owned by a grouped coupon receipt that never landed. A receipt with a
 * refused leg is resumed on a later pass and finishes its remaining credits
 * then, so its members keep their payee locks even when this pass's cash bound
 * no longer covers their amounts. A landed receipt only closes its claim
 * records and needs no payee lock.
 */
export async function unfinishedSovereignCouponBatchClaimIds(db: Db): Promise<string[]> {
  return (await loadPartialCouponReceipts(db))
    .filter((row) => String(row._id).startsWith("sovereign-coupon-batch:"))
    .flatMap(batchMembers);
}

/** One claim-record close-out per landed batch, keyed by budget and receipt. */
export type CouponBatchCloseOp = {
  updateMany: {
    filter: Filter<SovereignCouponClaimRecord>;
    update: { $set: { settledTurn: number } };
  };
};

/**
 * Close-out writes for the claim records a landed grouped receipt paid. The
 * receipt, not the record, is the authority: a crash before these land leaves
 * the record open and the next attempt finds it in the batch membership and
 * closes it here, paying nothing. A pass-wide caller flushes them together,
 * because the receipts of different budgets own different claim records.
 */
function couponBatchCloseOps(
  budgetId: string,
  batches: readonly CouponBatchRecord[],
  open: readonly FundedSovereignCouponClaim[]
): CouponBatchCloseOp[] {
  const openIds = new Set(open.map((claim) => claim.id));
  return batches.flatMap((batch) => {
    const ids = batchMembers(batch).filter((id) => openIds.has(id));
    if (!ids.length) return [];
    return [
      {
        updateMany: {
          filter: { _id: { $in: ids }, budgetId, ...OPEN_CLAIM },
          update: { $set: { settledTurn: batchTurn(batch) } },
        },
      },
    ];
  });
}

async function markBatchMembersSettled(
  db: Db,
  budgetId: string,
  batches: CouponBatchRecord[],
  open: FundedSovereignCouponClaim[]
): Promise<void> {
  const ops = couponBatchCloseOps(budgetId, batches, open);
  if (ops.length) await sovereignCouponClaimStore(db).bulkWrite(ops, { ordered: false });
}

/**
 * Claims per grouped receipt. The receipt stores its member ids, so this bounds
 * the receipt document and the claim close-out write; a larger backlog drains
 * over the following turns.
 */
const MAX_BATCH_CLAIMS = 2000;

// Corporate claims join the prepared pass with their frozen currency guards intact.
function isBatchable(
  claim: FundedSovereignCouponClaim,
  budgetId: string,
  attempt: number,
  allowCorporate = false
) {
  if (!allowCorporate && claim.holders.some((holder) => holder.kind === "corporation"))
    return false;
  try {
    return checkBalancedTransfer(payoutTransition(claim, budgetId, attempt).legs).length === 0;
  } catch {
    return false;
  }
}
