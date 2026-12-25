import { ObjectId, type Db } from "mongodb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import type { Bill, BillStatus } from "@/lib/db/types/legislation";
import type { LegislatureCommandResult } from "@/lib/legislature/commands/types";
import { createSystemNewsPost } from "@/lib/news";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import {
  earmarkFiscalHawkPenalty,
  earmarkTotalLocal,
  resolveBillSpendingBasisLocal,
  validateEarmarkRiderAddition,
  type BillEarmarkRider,
  type EarmarkRiderCandidate,
} from "../rules/earmarkRiders";

export const EARMARK_ELIGIBLE_STATUSES: readonly BillStatus[] = [
  "proposed",
  "active",
  "active_other",
  "active_both",
  "filibustered",
];

/**
 * Chamber leadership roles authorized to attach regional earmark riders
 * alongside the bill sponsor (or admin override).
 */
export const EARMARK_LEADERSHIP_ROLES = [
  "speaker_of_the_house",
  "majority_leader_house",
  "minority_leader_house",
  "majority_whip_house",
  "minority_whip_house",
  "majority_leader_senate",
  "minority_leader_senate",
  "majority_whip_senate",
  "minority_whip_senate",
  "speaker_of_the_bundestag",
  "speaker_ng_reps",
  "president_ng_senate",
] as const;

export interface EarmarkActorCharacter {
  _id: ObjectId;
  name: string;
  party?: string | null;
}

export interface AddEarmarkRiderParams {
  db: Db;
  billId: string;
  character: EarmarkActorCharacter;
  input: EarmarkRiderCandidate;
  isAdmin?: boolean;
  now?: Date;
}

/**
 * Check whether the actor is authorized to attach a regional earmark rider:
 * bill sponsor, seated chamber leadership (speaker / majority & minority
 * leaders / majority & minority whips), or admin override.
 */
export async function canAttachEarmarkRider(
  db: Db,
  bill: Pick<Bill, "sponsorId">,
  characterId: ObjectId | null | undefined,
  isAdmin?: boolean
): Promise<{ authorized: boolean; roleLabel: string }> {
  if (isAdmin) {
    return { authorized: true, roleLabel: "Administrator" };
  }
  if (!characterId) {
    return { authorized: false, roleLabel: "" };
  }
  if (bill.sponsorId && bill.sponsorId.equals(characterId)) {
    return { authorized: true, roleLabel: "Bill Sponsor" };
  }
  const leader = await congressLeadersCollection(db).findOne(
    {
      characterId,
      role: { $in: [...EARMARK_LEADERSHIP_ROLES] },
    },
    { projection: { role: 1 } }
  );
  if (leader?.role) {
    return {
      authorized: true,
      roleLabel: String(leader.role).split("_").join(" "),
    };
  }
  return { authorized: false, roleLabel: "" };
}

/**
 * Attach a regional earmark rider to an active or proposed bill using an
 * optimistic-concurrency atomic update on the existing rider count so
 * concurrent requests cannot bypass the 3-rider or 5% spending cap.
 */
export async function addEarmarkRider({
  db,
  billId,
  character,
  input,
  isAdmin = false,
  now = new Date(),
}: AddEarmarkRiderParams): Promise<LegislatureCommandResult> {
  if (!ObjectId.isValid(billId)) {
    return { status: 400, body: { error: "Invalid bill ID." } };
  }

  const bill = await billsCollection(db).findOne({ _id: new ObjectId(billId) });
  if (!bill) {
    return { status: 404, body: { error: "Bill not found." } };
  }

  if (!EARMARK_ELIGIBLE_STATUSES.includes(bill.status)) {
    return {
      status: 409,
      body: {
        error: "Regional earmark riders can only be attached while a bill is proposed or active.",
      },
    };
  }

  const authCheck = await canAttachEarmarkRider(db, bill, character._id, isAdmin);
  if (!authCheck.authorized) {
    return {
      status: 403,
      body: {
        error:
          "Only chamber leadership (Speaker, Majority/Minority Leaders, Whips) or the bill sponsor may attach regional earmark riders.",
      },
    };
  }

  const billTotalSpendingLocal = resolveBillSpendingBasisLocal(bill);
  if (billTotalSpendingLocal <= 0) {
    return {
      status: 409,
      body: {
        error:
          "This bill does not have a priced spending basis to enforce the 5% earmark cap.",
      },
    };
  }

  const existingRiders = bill.earmarkRiders ?? [];
  const validation = validateEarmarkRiderAddition(existingRiders, input, billTotalSpendingLocal);
  if (!validation.ok) {
    const status =
      validation.code === "MAX_RIDERS_EXCEEDED" ||
      validation.code === "DUPLICATE_STATE" ||
      validation.code === "CAP_EXCEEDED"
        ? 409
        : 400;
    return { status, body: { error: validation.error, code: validation.code } };
  }

  const currentTurn = await getCurrentTurn(db);
  const rider: BillEarmarkRider = {
    id: new ObjectId().toHexString(),
    stateId: validation.normalizedStateId,
    category: validation.normalizedCategory,
    amountLocal: input.amountLocal,
    addedByCharacterId: character._id.toHexString(),
    addedByPartyId: character.party ? String(character.party) : "",
    addedAtTurn: currentTurn,
  };

  // Guard on exact observed rider count so any concurrent insert fails closed.
  const concurrencyFilter =
    existingRiders.length === 0
      ? {
          _id: bill._id,
          status: { $in: [...EARMARK_ELIGIBLE_STATUSES] },
          $or: [{ earmarkRiders: { $exists: false } }, { earmarkRiders: { $size: 0 } }],
        }
      : {
          _id: bill._id,
          status: { $in: [...EARMARK_ELIGIBLE_STATUSES] },
          earmarkRiders: { $size: existingRiders.length },
          "earmarkRiders.stateId": { $ne: validation.normalizedStateId },
        };

  const result = await billsCollection(db).updateOne(concurrencyFilter, {
    $push: { earmarkRiders: rider },
    $set: { updatedAt: now },
  });

  if (result.modifiedCount !== 1) {
    return {
      status: 409,
      body: {
        error: "This bill's earmark riders changed concurrently. Please refresh and try again.",
      },
    };
  }

  const updatedRiders = [...existingRiders, rider];
  const totalEarmarkLocal = earmarkTotalLocal(updatedRiders);
  const fiscalHawkPenalty = earmarkFiscalHawkPenalty(updatedRiders, billTotalSpendingLocal);

  await afterCommit(db, async () => {
    try {
      await createSystemNewsPost(
        `${character.name} (${authCheck.roleLabel}) attached a ${validation.normalizedCategory} earmark rider for ${validation.normalizedStateId} (${Math.round(input.amountLocal).toLocaleString("en-US")}) to "${bill.title}".`,
        "legislation",
        {
          title: `Regional Earmark Rider Added to ${bill.title}`,
          db: unboundDb(db),
        }
      );
    } catch {
      // News wire publication must never roll back or fail a committed rider.
    }
  });

  return {
    status: 200,
    body: {
      ok: true,
      rider,
      earmarkRiders: updatedRiders,
      totalEarmarkLocal,
      billTotalSpendingLocal,
      fiscalHawkPenalty,
    },
  };
}
