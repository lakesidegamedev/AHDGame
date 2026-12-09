import { ensureGovernmentApproval } from "@/lib/approval/ensureGovernmentApproval";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import { type Db } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import type { CrisisAidCommitment } from "@/lib/db/types/crisisAid";
import { AID_FAILED_PENALTY, AID_PENALTY_TURNS } from "@/lib/constants/crises";
import { refundTreasurySpend } from "@/lib/budget/treasurySpend";
import { applyEffectsForCrisis } from "@/lib/crises/interactionEngine";
import { applyCrisisEffects } from "@/lib/crises/applyEffects";
import { logWireEvent } from "@/lib/wireEvent";
import type { CrisisEffect } from "@/lib/db/types/crisis";
import { billsCollection } from "@/lib/db/repositories/bills";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import type { Document } from "mongodb";
import type { DeferConflictSideEffect } from "@/lib/livingConflict/processTurn";
import { crisisAidCommitmentsCollection } from "@/lib/db/repositories/crisisAidCommitments";

/** Vetoed bills proceed to override handling and keep their commitment pending. */
export function isResolvedBillStatus(status: Bill["status"]): "passed" | "failed" | null {
  if (status === "signed") return "passed";
  if (status === "failed" || status === "withdrawn" || status === "override_failed")
    return "failed";
  return null;
}

function negate(effects: CrisisEffect[]): CrisisEffect[] {
  return effects.map((e) => ({ ...e, value: -e.value }));
}

async function incApproval(db: Db, countryId: string, delta: number): Promise<void> {
  await ensureGovernmentApproval(db, [countryId]);
  await governmentApprovalsCollection<Document & { _id: string }>(db).updateOne(
    { _id: countryId },
    approvalDeltaUpdate(delta)
  );
}

/** Finalize a single resolved commitment: pass = stands; fail = clawback + penalty. */
async function finalizeCrisisAid(
  db: Db,
  commitment: CrisisAidCommitment,
  passed: boolean,
  currentTurn: number,
  deferSideEffect?: DeferConflictSideEffect
): Promise<void> {
  const now = new Date();
  if (passed) {
    const claimed = await crisisAidCommitmentsCollection(db).updateOne(
      { _id: commitment._id, status: "pending" },
      { $set: { status: "passed", resolvedAt: now, updatedAt: now } }
    );
    if (claimed.matchedCount === 0) return;
    await announceAidOutcome(db, deferSideEffect, () =>
      logWireEvent(
        "crisis_aid_passed",
        `Emergency aid from ${commitment.senderCountryId} was approved.`,
        {
          href: `/world/crises/${commitment.crisisId.toString()}`,
        }
      )
    );
    return;
  }

  // Claim the clawback first, so a failure below cannot repeat the reversal next turn.
  const claimed = await crisisAidCommitmentsCollection(db).updateOne(
    { _id: commitment._id, status: "pending" },
    {
      $set: {
        status: "failed",
        approvalPenaltyExpiresTurn: currentTurn + AID_PENALTY_TURNS,
        penaltyReversed: false,
        resolvedAt: now,
        updatedAt: now,
      },
    }
  );
  if (claimed.modifiedCount === 0) return;

  // The refund reverses the pledge's own keyed spend, so it lands once.
  await refundTreasurySpend(db, commitment.senderCountryId, commitment.treasuryDebited, {
    flow: "crisis_aid",
    key: `crisis-aid:${commitment.crisisId.toString()}:${commitment.senderCountryId}`,
    site: "crises/aidFinalize",
  });
  await applyEffectsForCrisis(db, commitment.crisisId, negate(commitment.recoveryEffects));
  await applyCrisisEffects(db, negate(commitment.senderEffects), [], [commitment.senderCountryId]);
  await incApproval(db, commitment.senderCountryId, -AID_FAILED_PENALTY);
  await announceAidOutcome(db, deferSideEffect, () =>
    logWireEvent(
      "crisis_aid_failed",
      `${commitment.senderCountryId}'s aid bill failed; the pledge was clawed back.`,
      {
        href: `/world/crises/${commitment.crisisId.toString()}`,
      }
    )
  );
}

async function announceAidOutcome(
  db: Db,
  defer: DeferConflictSideEffect | undefined,
  announce: () => Promise<void>
): Promise<void> {
  await afterCommit(db, async () => {
    if (defer) defer("crisisTurn.aidResolution", announce);
    else await announce();
  });
}

/** Sweep pending commitments whose bills have resolved; finalize each. */
export async function processCrisisAidResolutions(
  db: Db,
  currentTurn: number,
  deferSideEffect?: DeferConflictSideEffect
): Promise<{ passed: number; failed: number }> {
  const pending = await crisisAidCommitmentsCollection(db).find({ status: "pending" }).toArray();
  if (!pending.length) return { passed: 0, failed: 0 };
  const billIds = [...new Map(pending.map(({ billId }) => [String(billId), billId])).values()];
  const bills = await billsCollection(db)
    .find({ _id: { $in: billIds } }, { projection: { status: 1 } })
    .toArray();
  const billsById = new Map(bills.map((bill) => [String(bill._id), bill]));

  let passed = 0;
  let failed = 0;
  for (const c of pending) {
    const bill = billsById.get(String(c.billId));
    if (!bill) continue;
    const outcome = isResolvedBillStatus(bill.status);
    if (!outcome) continue;
    await withSessionDb(db, (tx) =>
      finalizeCrisisAid(tx, c, outcome === "passed", currentTurn, deferSideEffect)
    );
    if (outcome === "passed") passed++;
    else failed++;
  }
  return { passed, failed };
}

/** Reverse expired failed-vote approval penalties exactly once. */
async function reverseCrisisAidPenaltiesInTransaction(
  db: Db,
  currentTurn: number
): Promise<number> {
  const due = await crisisAidCommitmentsCollection(db)
    .find({
      status: "failed",
      penaltyReversed: { $ne: true },
      approvalPenaltyExpiresTurn: { $lte: currentTurn },
    })
    .toArray();
  if (due.length === 0) return 0;
  const claimed = await crisisAidCommitmentsCollection(db).bulkWrite(
    due.map((c) => ({
      updateOne: {
        filter: { _id: c._id, penaltyReversed: { $ne: true } },
        update: { $set: { penaltyReversed: true, updatedAt: new Date() } },
      },
    }))
  );
  if (typeof claimed?.matchedCount === "number" && claimed.matchedCount !== due.length)
    throw new Error("Aid penalty expiry changed during reversal");
  const totals = new Map<string, number>();
  for (const c of due)
    totals.set(c.senderCountryId, (totals.get(c.senderCountryId) ?? 0) + AID_FAILED_PENALTY);
  await ensureGovernmentApproval(db, [...totals.keys()]);
  await governmentApprovalsCollection<Document & { _id: string }>(db).bulkWrite(
    [...totals].map(([countryId, delta]) => ({
      updateOne: {
        filter: { _id: countryId },
        update: approvalDeltaUpdate(delta),
      },
    }))
  );
  return due.length;
}

export async function reverseCrisisAidPenalties(
  db: Db,
  ...args: Parameters<typeof reverseCrisisAidPenaltiesInTransaction> extends [Db, ...infer Rest]
    ? Rest
    : never
) {
  return withSessionDb(db, (tx) => reverseCrisisAidPenaltiesInTransaction(tx, ...args));
}
