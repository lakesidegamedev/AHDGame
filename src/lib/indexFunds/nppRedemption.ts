import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/**
 * Gated autonomous NPP index-fund redemptions, using the same
 * `enqueueRedemption` path as the player route so the cron pays out later.
 *
 * Properties: bounded per turn per position; never exceeds held units
 * (balance-gated `debitFundPosition`); planner is pure and deterministically
 * ordered. When the flag is off, returns zero with no writes.
 */

import { ObjectId, type ClientSession, type Db } from "mongodb";
import type {
  IndexFund,
  IndexFundPosition,
  IndexFundRedemptionQueueEntry,
  IndexFundTransaction,
} from "@/lib/db/types/indexFund";
import {
  debitFundPosition,
  enqueueRedemption,
  insertFundTransaction,
} from "@/lib/indexFunds/fundQueries";
import { boundedParallelMap } from "@/lib/indexFunds/boundedParallelMap";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { indexFundTransactionsCollection } from "@/lib/db/repositories/indexFundTransactions";
import { indexFundRedemptionQueueCollection } from "@/lib/db/repositories/indexFundRedemptionQueue";
import { indexFundPositionsCollection } from "@/lib/db/repositories/indexFundPositions";
import type { Document } from "mongodb";

/** Mirrors `NPRiskArchetype` in nppInvesting.ts (kept local to avoid an import cycle). */
export type NppRiskArchetype = "conservative" | "moderate" | "aggressive";

/**
 * Hard per-turn cap on how much of a single position an autonomous NPP may
 * redeem. Small enough that a position decays toward target over many turns
 * rather than being dumped in one pass.
 */
export const NPP_FUND_REDEMPTION_MAX_FRACTION_PER_TURN = 0.1;

/**
 * Archetype target share of total investment wealth (cash + fund value) that
 * the NPP wants to hold in fund units. When the realized fund share runs above
 * this, the excess is the redemption budget for the turn. Conservative NPPs
 * hold proportionally more cash, aggressive ones more funds.
 */
export const NPP_ARCHETYPE_TARGET_FUND_SHARE: Record<NppRiskArchetype, number> = {
  conservative: 0.55,
  moderate: 0.65,
  aggressive: 0.75,
};

/** Archetype's target fund share of total investment wealth. */
export function nppTargetFundShare(archetype: NppRiskArchetype): number {
  return NPP_ARCHETYPE_TARGET_FUND_SHARE[archetype];
}

/** One NPP's fund position as the planner sees it. */
export type NppHeldFundPosition = {
  fundId: ObjectId;
  units: number;
  /** Fund NAV used to value the position this pass. */
  quotedNav: number;
};

/** A planned redemption: `units` of `fundId` to queue for the cron to pay. */
export type NppRedemptionIntent = {
  fundId: ObjectId;
  units: number;
};

/**
 * Pure, deterministic redemption planner. Returns the whole units of each fund
 * an NPP should queue this pass to walk its fund share back toward its
 * archetype target.
 *
 * Bounds, all of which make the result safe to hand straight to the guarded
 * debit: each position contributes at most
 * `floor(units * NPP_FUND_REDEMPTION_MAX_FRACTION_PER_TURN)` units, never more
 * than it holds, and the running total never exceeds the overweight value.
 */
export function planNppFundRedemptions(input: {
  archetype: NppRiskArchetype;
  cashAnchor: number;
  positions: NppHeldFundPosition[];
}): NppRedemptionIntent[] {
  const positions = input.positions.filter(
    (p) =>
      Number.isFinite(p.units) && p.units >= 1 && Number.isFinite(p.quotedNav) && p.quotedNav > 0
  );
  if (positions.length === 0) return [];

  const cashAnchor = Number.isFinite(input.cashAnchor) ? Math.max(0, input.cashAnchor) : 0;
  const fundValueAnchor = positions.reduce((sum, p) => sum + Math.floor(p.units) * p.quotedNav, 0);
  const totalWealthAnchor = cashAnchor + fundValueAnchor;
  if (totalWealthAnchor <= 0 || fundValueAnchor <= 0) return [];

  const targetFundValueAnchor = nppTargetFundShare(input.archetype) * totalWealthAnchor;
  let remainingExcessAnchor = fundValueAnchor - targetFundValueAnchor;
  if (remainingExcessAnchor <= 0) return [];

  // Deterministic order: largest position value first, ties broken by fund id so
  // the same portfolio always yields the same plan.
  const ordered = [...positions].sort((a, b) => {
    const av = Math.floor(a.units) * a.quotedNav;
    const bv = Math.floor(b.units) * b.quotedNav;
    if (bv !== av) return bv - av;
    return a.fundId.toString().localeCompare(b.fundId.toString());
  });

  const intents: NppRedemptionIntent[] = [];
  for (const position of ordered) {
    if (remainingExcessAnchor <= 0) break;
    const heldUnits = Math.max(0, Math.floor(position.units));
    const fractionCap = Math.floor(heldUnits * NPP_FUND_REDEMPTION_MAX_FRACTION_PER_TURN);
    if (fractionCap <= 0) continue;
    const excessUnits = Math.floor(remainingExcessAnchor / position.quotedNav);
    const units = Math.min(fractionCap, excessUnits, heldUnits);
    if (units <= 0) continue;
    intents.push({ fundId: position.fundId, units });
    remainingExcessAnchor -= units * position.quotedNav;
  }
  return intents;
}

export type NppRedemptionPassResult = {
  redemptionsQueued: number;
  unitsRedeemed: number;
  errors: string[];
};

/**
 * Execute the autonomous redemption policy for every NPP that holds fund units.
 *
 * Gated on `gameConfig.nppFundRedemptionEnabled === true`. Off/absent is a
 * read-only no-op so the calling pass stays byte-identical. Each queued
 * redemption debits the NPP position and burns fund unit supply at request
 * time (exactly like the player route), so the cron's `processQueuedRedemptions`
 * only has to pay cash and can never leave an orphan position behind.
 */
/** NPPs whose redemption intents run at once; each NPP's intents stay in order. */
export const NPP_REDEMPTION_CONCURRENCY = 16;

export async function processNppFundRedemptions(
  db: Db,
  options: {
    currentTurn: number;
    /** Funds loaded by the calling pass; supplies `quotedNav`/`unitSupply`. */
    activeFunds: IndexFund[];
    /** Archetype per NPP id, from the investing pass's roster (no extra read). */
    archetypesByNppId: ReadonlyMap<string, NppRiskArchetype>;
    positionsSnapshot?: readonly IndexFundPosition[];
    gameConfig?: { nppFundRedemptionEnabled?: boolean } | null;
    cashByNppId?: ReadonlyMap<string, number>;
  }
): Promise<NppRedemptionPassResult> {
  if (options.currentTurn <= 0) return { redemptionsQueued: 0, unitsRedeemed: 0, errors: [] };
  const enabled =
    options.gameConfig !== undefined
      ? options.gameConfig?.nppFundRedemptionEnabled
      : (
          await gameConfigCollection(db).findOne(
            { _id: "default" },
            { projection: { nppFundRedemptionEnabled: 1 } }
          )
        )?.nppFundRedemptionEnabled;
  if (enabled !== true) return { redemptionsQueued: 0, unitsRedeemed: 0, errors: [] };
  try {
    return await withTurnValueSettlement(
      db,
      "npp-fund-redemptions",
      options.currentTurn,
      async (db) => {
        const result = await processNppFundRedemptionsWork(db, options);
        if (result.errors.length) throw new Error(result.errors.join("; "));
        return result;
      }
    );
  } catch (error) {
    return {
      redemptionsQueued: 0,
      unitsRedeemed: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}
async function processNppFundRedemptionsWork(
  db: Db,
  options: Parameters<typeof processNppFundRedemptions>[1]
): Promise<NppRedemptionPassResult> {
  const errors: string[] = [];
  let redemptionsQueued = 0;
  let unitsRedeemed = 0;

  const activeFunds = options.cashByNppId
    ? options.activeFunds
    : await indexFundsCollection<IndexFund>(db)
        .find(
          { _id: { $in: options.activeFunds.map((fund) => fund._id) }, status: "active" },
          { projection: { quotedNav: 1, unitSupply: 1 } }
        )
        .toArray();
  const fundById = new Map(activeFunds.map((fund) => [fund._id.toString(), fund]));

  const positions =
    options.positionsSnapshot ??
    (await indexFundPositionsCollection<IndexFundPosition>(db)
      .find({ holderKind: "npp" }, { projection: { nppId: 1, fundId: 1, units: 1 } })
      .toArray());

  const positionsByNppId = new Map<string, IndexFundPosition[]>();
  for (const position of positions) {
    if (!position.nppId) continue;
    const key = position.nppId.toString();
    const list = positionsByNppId.get(key);
    if (list) list.push(position);
    else positionsByNppId.set(key, [position]);
  }

  const candidateNppIds = [...positionsByNppId.keys()]
    .filter((id) => options.archetypesByNppId.has(id))
    .map((id) => new ObjectId(id))
    .sort((a, b) => a.toString().localeCompare(b.toString()));
  if (candidateNppIds.length === 0) {
    return { redemptionsQueued: 0, unitsRedeemed: 0, errors };
  }

  const cashByNppId =
    options.cashByNppId ??
    new Map(
      (
        await nppsCollection<{ _id: ObjectId; nppInvestmentCashAnchor?: number }>(db)
          .find({ _id: { $in: candidateNppIds } }, { projection: { nppInvestmentCashAnchor: 1 } })
          .toArray()
      ).map((doc) => [doc._id.toString(), doc.nppInvestmentCashAnchor ?? 0])
    );
  // Plan every intent up front. The planner is pure, so this is the same set
  // of intents, in the same per-NPP order, the lanes below used to plan inline.
  const now = new Date();
  const planned: PlannedNppRedemption[] = [];
  for (const nppId of candidateNppIds) {
    const nppKey = nppId.toString();
    const archetype = options.archetypesByNppId.get(nppKey);
    if (!archetype) continue;

    const heldPositions: NppHeldFundPosition[] = [];
    for (const position of positionsByNppId.get(nppKey) ?? []) {
      const fund = fundById.get(String(position.fundId));
      if (!fund || !Number.isFinite(fund.quotedNav) || fund.quotedNav <= 0) continue;
      heldPositions.push({
        fundId: position.fundId,
        units: position.units ?? 0,
        quotedNav: fund.quotedNav,
      });
    }

    const intents = planNppFundRedemptions({
      archetype,
      cashAnchor: cashByNppId.get(nppKey) ?? 0,
      positions: heldPositions,
    });
    for (const intent of intents) {
      const fund = fundById.get(intent.fundId.toString());
      const position = heldPositions.find((row) => row.fundId.equals(intent.fundId));
      if (fund && position)
        planned.push({ nppId, intent, quotedNav: fund.quotedNav, unitsBefore: position.units });
    }
  }
  if (planned.length === 0) return { redemptionsQueued, unitsRedeemed, errors };

  // Fast path: every intent in one transaction, one bulk write per collection.
  // It commits only when every guard the per-intent path checks would pass, so
  // the end state is the one the per-intent path reaches when nothing skips.
  // Any miss aborts the whole batch and the per-intent path below runs instead.
  const batched = await applyNppRedemptionsAtomically(db, planned, now);
  if (batched.status === "applied") {
    for (const p of planned) unitsRedeemed += p.intent.units;
    return { redemptionsQueued: planned.length, unitsRedeemed, errors };
  }
  if (batched.status === "failed") {
    // The commit may or may not have landed, so re-running could redeem twice.
    // The intents are re-planned from fresh positions on the next pass.
    errors.push(`NPP redemptions batch: ${batched.message}`);
    return { redemptionsQueued, unitsRedeemed, errors };
  }

  const sequential = await applyNppRedemptionsSequentially(db, planned, now);
  redemptionsQueued += sequential.redemptionsQueued;
  unitsRedeemed += sequential.unitsRedeemed;
  errors.push(...sequential.errors);
  return { redemptionsQueued, unitsRedeemed, errors };
}

export type PlannedNppRedemption = {
  nppId: ObjectId;
  intent: NppRedemptionIntent;
  quotedNav: number;
  unitsBefore?: number;
};

/** Thrown inside the batch transaction when a guard misses, to abort it. */
class NppRedemptionGuardMiss extends Error {}

type AtomicOutcome =
  { status: "applied" } | { status: "unavailable" } | { status: "failed"; message: string };

async function applyNppRedemptionsAtomically(
  db: Db,
  planned: PlannedNppRedemption[],
  now: Date
): Promise<AtomicOutcome> {
  try {
    await withSessionDb(db, (db) => writeNppRedemptionBatch(db, planned, now));
    return { status: "applied" };
  } catch (error) {
    // The enclosing transaction owns any position debits that preceded the miss.
    if (error instanceof NppRedemptionGuardMiss) {
      if (boundSession(db)) throw error;
      return { status: "unavailable" };
    }
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The writes of every planned redemption as one bulk call per collection, in
 * the order the per-intent path issues them. Throws NppRedemptionGuardMiss when
 * any position debit or supply burn would have been skipped, so the caller's
 * transaction rolls the batch back. Exported for the equivalence test.
 */
export async function writeNppRedemptionBatch(
  db: Db,
  planned: PlannedNppRedemption[],
  now: Date,
  session?: ClientSession
): Promise<void> {
  const opts = session ? { session } : {};
  const identity = (p: PlannedNppRedemption) => ({
    fundId: p.intent.fundId,
    holderKind: "npp" as const,
    nppId: p.nppId,
  });

  // Same balance-gated pipeline debit as debitFundPosition, in intent order,
  // stamped with the clock at the debit as debitFundPosition stamps it.
  const debitedAt = new Date();
  const debit = await indexFundPositionsCollection<Document>(db).bulkWrite(
    planned.map((p) => ({
      updateOne: {
        filter: { ...identity(p), units: p.unitsBefore ?? { $gte: p.intent.units } },
        update: [
          {
            $set: {
              units: { $subtract: ["$units", p.intent.units] },
              legacyUnits: {
                $max: [0, { $subtract: [{ $ifNull: ["$legacyUnits", "$units"] }, p.intent.units] }],
              },
              updatedAt: debitedAt,
            },
          },
        ],
      },
    })),
    { ordered: false, ...opts }
  );
  if (debit.matchedCount !== planned.length) throw new NppRedemptionGuardMiss();

  // debitFundPosition removes a position the debit took to zero.
  const emptied = planned.filter((p) => p.unitsBefore == null || p.unitsBefore <= p.intent.units);
  if (emptied.length > 0) {
    await indexFundPositionsCollection<Document>(db).bulkWrite(
      emptied.map((p) => ({ deleteOne: { filter: { ...identity(p), units: { $lte: 0 } } } })),
      { ordered: false, ...opts }
    );
  }

  // Aggregate each fund's guard so repeated intents debit its supply once.
  const unitsByFund = new Map<string, { fundId: ObjectId; units: number }>();
  for (const p of planned) {
    const key = p.intent.fundId.toString();
    const entry = unitsByFund.get(key) ?? { fundId: p.intent.fundId, units: 0 };
    entry.units += p.intent.units;
    unitsByFund.set(key, entry);
  }
  const burn = await indexFundsCollection<IndexFund>(db).bulkWrite(
    [...unitsByFund.values()].map(({ fundId, units }) => ({
      updateOne: {
        filter: { _id: fundId, unitSupply: { $gte: units } },
        update: { $inc: { unitSupply: -units }, $set: { updatedAt: now } },
      },
    })),
    { ordered: false, ...opts }
  );
  if (burn.matchedCount !== unitsByFund.size) throw new NppRedemptionGuardMiss();

  await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(db).insertMany(
    planned.map((p) => queueEntryFor(p, now) as IndexFundRedemptionQueueEntry),
    { ordered: false, ...opts }
  );
  await indexFundTransactionsCollection<IndexFundTransaction>(db).insertMany(
    planned.map((p) => queuedTransactionFor(p, now) as IndexFundTransaction),
    { ordered: false, ...opts }
  );
}

function queueEntryFor(
  p: PlannedNppRedemption,
  now: Date
): Omit<IndexFundRedemptionQueueEntry, "_id"> {
  return {
    fundId: p.intent.fundId,
    holderKind: "npp",
    nppId: p.nppId,
    units: p.intent.units,
    requestedNavAnchor: p.quotedNav,
    requestedAmountAnchor: p.intent.units * p.quotedNav,
    paidAmountAnchor: 0,
    unitsBurnedAtRequest: true,
    status: "queued",
    createdAt: now,
    updatedAt: now,
  };
}

function queuedTransactionFor(
  p: PlannedNppRedemption,
  now: Date
): Omit<IndexFundTransaction, "_id"> {
  return {
    fundId: p.intent.fundId,
    kind: "redemption_queued",
    holderKind: "npp",
    nppId: p.nppId,
    units: p.intent.units,
    navAnchor: p.quotedNav,
    amountAnchor: p.intent.units * p.quotedNav,
    note: "NPP autonomous rebalance redemption queued",
    createdAt: now,
  };
}

/**
 * The per-intent path: each debit and burn is its own guarded write, so a
 * miss skips only that intent. Used on standalone Mongo and whenever the
 * batch would have skipped something. Exported for the equivalence test.
 */
export async function applyNppRedemptionsSequentially(
  db: Db,
  planned: PlannedNppRedemption[],
  now: Date
): Promise<NppRedemptionPassResult> {
  let redemptionsQueued = 0;
  let unitsRedeemed = 0;
  const byNpp = new Map<string, PlannedNppRedemption[]>();
  for (const p of planned) {
    const key = p.nppId.toString();
    const list = byNpp.get(key);
    if (list) list.push(p);
    else byNpp.set(key, [p]);
  }
  // NPPs are independent: each owns its positions, the fund supply burn is an
  // atomic guarded increment, and the queue and transaction rows are inserts.
  // Running NPPs in bounded lanes keeps every intent's writes in their
  // original order and only overlaps the round trips of different NPPs.
  const perNppErrors = await boundedParallelMap(
    [...byNpp.values()],
    NPP_REDEMPTION_CONCURRENCY,
    async (items): Promise<string[]> => {
      const nppErrors: string[] = [];
      for (const p of items) {
        const { nppId, intent } = p;
        try {
          const settled = await withAtomicResult(db, async (db) => {
            const debit = await debitFundPosition(
              db,
              intent.fundId,
              "npp",
              { nppId },
              intent.units
            );
            if (!debit.ok) return { ok: false };
            const burn = await indexFundsCollection<IndexFund>(db).updateOne(
              { _id: intent.fundId, unitSupply: { $gte: intent.units } },
              { $inc: { unitSupply: -intent.units }, $set: { updatedAt: now } }
            );
            if (burn.matchedCount !== 1) return { ok: false };
            await enqueueRedemption(db, queueEntryFor(p, now));
            await insertFundTransaction(db, queuedTransactionFor(p, now));
            return { ok: true };
          });
          if (!settled.ok) continue;

          redemptionsQueued++;
          unitsRedeemed += intent.units;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          nppErrors.push(`NPP ${nppId.toString()} redemption: ${message}`);
        }
      }
      return nppErrors;
    }
  );
  return { redemptionsQueued, unitsRedeemed, errors: perNppErrors.flat() };
}
