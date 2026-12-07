import type { NationalCrisisApprovalEffect } from "@/lib/approval/nationalCrisisApproval";
import { ensureGovernmentApproval } from "@/lib/approval/ensureGovernmentApproval";
import { loadAccountabilityAttributions } from "./attribution";
import { regionalApprovalFilter } from "@/lib/approval/rules/regionalIdentity";
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import { createHash } from "node:crypto";
import {
  ObjectId,
  type AnyBulkWriteOperation,
  type Collection,
  type Db,
  type Document,
} from "mongodb";
import {
  ELECTION_SHIFT_TURNS,
  boundPartyShift,
  judgeHolders,
  partyElectionPct,
  type HolderVerdict,
} from "@/lib/crises/v2/blame";
import type { CrisisInstance, CrisisRole } from "@/lib/crises/v2/types";
import { getCountryModifiersCollection } from "@/lib/db/collections/countryModifiers";
import type { CountryModifier } from "@/lib/db/types/events";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import type { StateApprovalHistory } from "@/lib/db/types/stateApproval";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { stateApprovalHistoryCollection } from "@/lib/db/repositories/stateApprovalHistory";

/** Roles whose party carries the electoral credit or blame for how they acted. */
const ELECTORAL_ROLES: ReadonlySet<CrisisRole> = new Set([
  "headOfState",
  "stateGovernor",
  "legislature",
  "partyLeader",
]);

export interface ConsequenceTargets {
  crisisId: ObjectId;
  scope: CrisisInstance["scope"];
  regionIds: readonly string[];
}

/** Writes already made on an earlier attempt, and a way to record each new one. */
export interface WriteReceipts {
  done: ReadonlySet<string>;
  mark(key: string): void;
}

export interface ConsequenceResult {
  approvalWrites: number;
  electionShifts: number;
}

const WITNESS_CAP = 200;

/**
 * Approval is additive, so the effect and its witness land in one document
 * update: the filter refuses a write whose witness is already on the document.
 */
function approvalWitness(witness: string) {
  return {
    $slice: [
      { $concatArrays: [{ $ifNull: ["$appliedCrisisEffects", []] }, [witness]] },
      -WITNESS_CAP,
    ],
  };
}

function shiftId(crisisId: ObjectId, countryId: string, partyId: string, region: string): ObjectId {
  const digest = createHash("sha256")
    .update(`${crisisId.toHexString()}:blame:${countryId}:${partyId}:${region}`)
    .digest("hex");
  return new ObjectId(digest.slice(0, 24));
}

/**
 * Ordered bulk write whose ops are each guarded by a witness on the target
 * document, so repeating any op, after a crash before the receipt save or an
 * error that never said what landed, changes nothing. Receipts only save the
 * round trip; the witness is the authority.
 */
async function writeReceipted<T extends Document>(
  collection: Collection<T>,
  items: { key: string; op: AnyBulkWriteOperation<T> }[],
  receipts: WriteReceipts | undefined
): Promise<void> {
  if (items.length === 0) return;
  try {
    const written = await collection.bulkWrite(
      items.map((item) => item.op),
      { ordered: true }
    );
    if (typeof written?.matchedCount === "number" && written.matchedCount < items.length) {
      const identities = items.map(({ op }) => {
        if (!("updateOne" in op)) throw new Error("Approval delivery requires updates");
        const { appliedCrisisEffects: _witness, ...identity } = op.updateOne.filter;
        return identity;
      });
      const existing = await collection.countDocuments({
        $or: identities,
      } as import("mongodb").Filter<T>);
      if (existing < items.length)
        throw new Error("Approval delivery needs an initialized regional snapshot");
    }
  } catch (error) {
    const failedAt = (error as { writeErrors?: { index?: number }[] }).writeErrors?.[0]?.index;
    for (const item of items.slice(0, failedAt ?? 0)) receipts?.mark(item.key);
    throw error;
  }
  for (const item of items) receipts?.mark(item.key);
}

/**
 * Turns the accountability ledger into approval changes for the offices that
 * carry one (national approval for the head of state, state approval for a
 * governor) and into a bounded, expiring vote-share shift for each holder's
 * party in the places the crisis reached. Approval is additive, so each write
 * carries a witness on the document it changes, so a retry cannot repeat it; the shift ids
 * are stable so a repeat run overwrites nothing new.
 */
export async function settleCrisisConsequences(
  db: Db,
  instance: Pick<CrisisInstance, "ledger">,
  targets: ConsequenceTargets,
  turn: number,
  receipts?: WriteReceipts
): Promise<ConsequenceResult> {
  const verdicts = judgeHolders(instance.ledger);
  const result: ConsequenceResult = { approvalWrites: 0, electionShifts: 0 };
  if (verdicts.length === 0) return result;

  const holderIds = verdicts
    .filter((v) => v.attribution === undefined && ObjectId.isValid(v.holderId))
    .map((v) => new ObjectId(v.holderId));
  const actors = await loadAccountabilityAttributions(
    db,
    holderIds.map((id) => id.toString())
  );

  const lastHeadAction = new Map<string, number>();
  for (const entry of instance.ledger) {
    if (entry.role === "headOfState") {
      lastHeadAction.set(
        entry.holderId,
        Math.max(entry.turn, lastHeadAction.get(entry.holderId) ?? 0)
      );
    }
  }
  const nationalApproval = new Map<string, NationalCrisisApprovalEffect[]>();
  const stateApproval = new Map<string, { countryId: string; stateId: string; delta: number }>();
  const partyShift = new Map<string, { countryId: string; partyId: string; pct: number }>();

  for (const verdict of verdicts) {
    const actor =
      verdict.attribution === undefined ? actors.get(verdict.holderId) : verdict.attribution;
    if (!actor?.countryId) continue;
    const countryId = actor.countryId;

    if (verdict.role === "headOfState") {
      const effects = nationalApproval.get(countryId) ?? [];
      effects.push({
        holderId: verdict.holderId,
        holderTurn: lastHeadAction.get(verdict.holderId)!,
        delta: verdict.approvalDelta,
        startsAtTurn: turn,
        expiresAtTurn: turn + ELECTION_SHIFT_TURNS,
      });
      nationalApproval.set(countryId, effects);
    } else if (verdict.role === "stateGovernor") {
      const state = actor.stateId;
      if (state) {
        const stateId = state.toUpperCase();
        const key = `${countryId}:${stateId}`;
        const row = stateApproval.get(key) ?? { countryId, stateId, delta: 0 };
        row.delta += verdict.approvalDelta;
        stateApproval.set(key, row);
      }
    }

    if (ELECTORAL_ROLES.has(verdict.role) && actor.partyId) {
      const key = `${countryId}|${actor.partyId}`;
      const row = partyShift.get(key) ?? { countryId, partyId: actor.partyId, pct: 0 };
      row.pct += partyElectionPct(verdict.approvalDelta);
      partyShift.set(key, row);
    }
  }

  const nationalOps: { key: string; op: AnyBulkWriteOperation<GovernmentApproval> }[] = [];
  for (const [countryId, effects] of nationalApproval) {
    const key = `national:${countryId}`;
    if (receipts?.done.has(key)) continue;
    const witness = `${targets.crisisId.toHexString()}:${key}`;
    nationalOps.push({
      key,
      op: {
        updateOne: {
          filter: {
            _id: countryId as GovernmentApproval["_id"],
            appliedCrisisEffects: { $ne: witness },
          },
          update: [
            {
              $set: {
                [`nationalCrisisApproval.settlement_${targets.crisisId.toHexString()}`]: effects,
                appliedCrisisEffects: approvalWitness(witness),
              },
            },
          ],
        },
      },
    });
  }
  const stateOps: { key: string; op: AnyBulkWriteOperation<StateApprovalHistory> }[] = [];
  for (const { stateId, countryId, delta } of stateApproval.values()) {
    const key = `state:${countryId}:${stateId}`;
    if (Math.abs(delta) < 0.01 || receipts?.done.has(key) || receipts?.done.has(`state:${stateId}`))
      continue;
    const witness = `${targets.crisisId.toHexString()}:${key}`;
    stateOps.push({
      key,
      op: {
        updateOne: {
          filter: {
            ...regionalApprovalFilter(countryId, stateId),
            appliedCrisisEffects: {
              $nin: [witness, `${targets.crisisId.toHexString()}:state:${stateId}`],
            },
          },
          update: approvalDeltaUpdate(delta, { appliedCrisisEffects: approvalWitness(witness) }),
        },
      },
    });
  }
  await ensureGovernmentApproval(db, [...nationalApproval.keys()]);
  await writeReceipted(governmentApprovalsCollection(db), nationalOps, receipts);
  await writeReceipted(stateApprovalHistoryCollection(db), stateOps, receipts);
  result.approvalWrites = nationalOps.length + stateOps.length;

  const regionIds =
    targets.scope === "local" || targets.scope === "state" ? [...targets.regionIds] : [];
  const regionKey = regionIds.join(",");
  const ops: AnyBulkWriteOperation<CountryModifier>[] = [];
  for (const { countryId, partyId, pct } of partyShift.values()) {
    const bounded = boundPartyShift(pct);
    if (Math.abs(bounded) < 0.01) continue;
    const doc: CountryModifier = {
      _id: shiftId(targets.crisisId, countryId, partyId, regionKey),
      countryId,
      kind: "crisisBlame",
      partyId,
      regionIds,
      pct: bounded,
      appliedAtTurn: turn,
      expiresAtTurn: turn + ELECTION_SHIFT_TURNS,
      sourceInstanceId: targets.crisisId,
      createdAt: new Date(),
    };
    ops.push({
      updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true },
    });
  }
  if (ops.length > 0) {
    await getCountryModifiersCollection(db).bulkWrite(ops, { ordered: false });
    result.electionShifts = ops.length;
  }
  return result;
}

export type { HolderVerdict };
