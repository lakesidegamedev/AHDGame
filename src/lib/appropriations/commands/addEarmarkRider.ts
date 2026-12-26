import { ObjectId, type Db } from "mongodb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { statesCollection } from "@/lib/db/repositories/states";
import { resolveBillCountryId } from "@/lib/congress/resolveBillCountryId";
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

export const EARMARK_ELIGIBLE_STATUSES: readonly BillStatus[] = ["proposed", "active"];

/**
 * Chamber presiding / majority leadership roles authorized to attach regional
 * earmark riders on same-country appropriations bills.
 */
export const EARMARK_LEADERSHIP_ROLES = [
  "speaker_of_the_house",
  "majority_leader_house",
  "majority_whip_house",
  "majority_leader_senate",
  "majority_whip_senate",
  "speaker_of_the_bundestag",
  "speaker_ng_reps",
  "president_ng_senate",
] as const;

const EARMARK_ROLE_COUNTRY: Record<(typeof EARMARK_LEADERSHIP_ROLES)[number], string> = {
  speaker_of_the_house: "US",
  majority_leader_house: "US",
  majority_whip_house: "US",
  majority_leader_senate: "US",
  majority_whip_senate: "US",
  speaker_of_the_bundestag: "DE",
  speaker_ng_reps: "NG",
  president_ng_senate: "NG",
};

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
 * bill sponsor (only while proposed), same-country majority/presiding chamber
 * leadership, or admin override.
 */
export async function canAttachEarmarkRider(
  db: Db,
  bill: Pick<Bill, "sponsorId" | "status" | "countryId" | "stateId" | "chamber">,
  characterId: ObjectId | null | undefined,
  isAdmin?: boolean,
  billCountryId?: string
): Promise<{ authorized: boolean; roleLabel: string }> {
  if (isAdmin) {
    return { authorized: true, roleLabel: "Administrator" };
  }
  if (!characterId) {
    return { authorized: false, roleLabel: "" };
  }
  if (bill.sponsorId && bill.sponsorId.equals(characterId) && bill.status === "proposed") {
    return { authorized: true, roleLabel: "Bill Sponsor" };
  }
  const resolvedCountry =
    billCountryId ?? (await resolveBillCountryId(db, bill as Bill)).toUpperCase();
  const allowedRolesForCountry = EARMARK_LEADERSHIP_ROLES.filter(
    (role) => EARMARK_ROLE_COUNTRY[role] === resolvedCountry
  );
  if (allowedRolesForCountry.length === 0) {
    return { authorized: false, roleLabel: "" };
  }
  const leader = await congressLeadersCollection(db).findOne(
    {
      characterId,
      role: { $in: allowedRolesForCountry },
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
 * Attach a regional earmark rider to a proposed or active-floor appropriations
 * bill using optimistic concurrency on rider count and bill spending basis.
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

  if (bill.category !== "appropriations" && !bill.supplyStatement) {
    return {
      status: 409,
      body: { error: "Regional earmark riders may only be attached to appropriations bills." },
    };
  }

  if (!EARMARK_ELIGIBLE_STATUSES.includes(bill.status)) {
    return {
      status: 409,
      body: {
        error:
          "Regional earmark riders can only be attached while a bill is proposed or on its initial active floor vote.",
      },
    };
  }

  const billCountryId = (await resolveBillCountryId(db, bill)).toUpperCase();
  const authCheck = await canAttachEarmarkRider(db, bill, character._id, isAdmin, billCountryId);
  if (!authCheck.authorized) {
    return {
      status: 403,
      body: {
        error:
          "Only same-country majority chamber leadership (or the bill sponsor while proposed) may attach regional earmark riders.",
      },
    };
  }

  const billTotalSpendingLocal = resolveBillSpendingBasisLocal(bill);
  if (billTotalSpendingLocal <= 0) {
    return {
      status: 409,
      body: {
        error: "This bill does not have a priced spending basis to enforce the 5% earmark cap.",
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

  const targetState = await statesCollection(db).findOne(
    { _id: validation.normalizedStateId.toUpperCase(), countryId: billCountryId },
    { projection: { _id: 1 } }
  );
  if (!targetState) {
    return {
      status: 400,
      body: {
        error: `Region "${validation.normalizedStateId}" does not belong to ${billCountryId}.`,
        code: "INVALID_STATE",
      },
    };
  }

  const canonicalStateId = String(targetState._id);
  const currentTurn = await getCurrentTurn(db);
  const rider: BillEarmarkRider = {
    id: new ObjectId().toHexString(),
    stateId: canonicalStateId,
    category: validation.normalizedCategory.toLowerCase(),
    amountLocal: input.amountLocal,
    addedByCharacterId: character._id.toHexString(),
    addedByPartyId: character.party ? String(character.party) : "",
    addedAtTurn: currentTurn,
  };

  // Guard on exact observed rider count, spending basis, and amendment revision.
  const baseFilter: Record<string, unknown> = {
    _id: bill._id,
    status: { $in: [...EARMARK_ELIGIBLE_STATUSES] },
    amendmentRevision: bill.amendmentRevision ?? { $exists: false },
    ...(bill.supplyStatement?.proposedTotal !== undefined
      ? { "supplyStatement.proposedTotal": bill.supplyStatement.proposedTotal }
      : {}),
  };
  const concurrencyFilter =
    existingRiders.length === 0
      ? {
          ...baseFilter,
          $or: [{ earmarkRiders: { $exists: false } }, { earmarkRiders: { $size: 0 } }],
        }
      : {
          ...baseFilter,
          earmarkRiders: { $size: existingRiders.length },
          "earmarkRiders.stateId": { $ne: canonicalStateId },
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
