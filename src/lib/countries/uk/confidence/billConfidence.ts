import type { Db, ObjectId } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { billsCollection } from "@/lib/db/repositories/bills";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { afterCommit } from "@/lib/db/sessionDb";
import { createNotifications } from "@/lib/notifications";

export async function designateConfidenceBill(
  db: Db,
  bill: Bill,
  pmId: ObjectId,
  turn: number,
  now: Date
) {
  if (bill.countryId !== "UK" || bill.status !== "active" || bill.currentChamber !== "commons")
    return { status: 409, body: { error: "Only an active Commons bill can be designated." } };
  if (bill.confidenceDesignation)
    return { status: 409, body: { error: "This bill is already a confidence matter." } };
  if (
    isVotingDeadlinePassed(bill.votingEndsAt, now, bill.votingEndsOnTurn, turn) ||
    bill.votingEndsOnTurn == null ||
    bill.votingEndsOnTurn - turn < 1
  )
    return { status: 409, body: { error: "At least one turn must remain in the vote." } };
  const clock = await gameStateCollection(db).findOneAndUpdate(
    { _id: "current", currentTurn: turn, isProcessing: { $ne: true }, processingTargetTurn: null },
    { $inc: { billConfidenceFence: 1 } },
    { returnDocument: "after" }
  );
  if (!clock) return { status: 409, body: { error: "Wait for the current turn to finish." } };
  const gov = await getGovernmentFormationsCollection(db).findOne({
    _id: "UK",
    status: "formed",
    pmCharacterId: pmId,
  });
  if (!gov?.formedAt)
    return {
      status: 403,
      body: { error: "Only the sitting Prime Minister may designate confidence matters." },
    };
  const seat = await electedOfficialsCollection(db).updateOne(
    { countryId: "UK", officeType: "commons", characterId: pmId, isNPP: { $ne: true } },
    { $inc: { billConfidenceRevision: 1 } }
  );
  if (!seat.matchedCount)
    return { status: 403, body: { error: "The Prime Minister must hold a Commons seat." } };
  const guarded = await getGovernmentFormationsCollection(db).updateOne(
    {
      _id: "UK",
      status: "formed",
      pmCharacterId: pmId,
      formedAt: gov.formedAt,
      formedTurn: gov.formedTurn,
    },
    { $inc: { billConfidenceRevision: 1 } }
  );
  if (!guarded.matchedCount) return { status: 409, body: { error: "The government changed." } };
  const updated = await billsCollection(db).updateOne(
    {
      _id: bill._id,
      status: "active",
      currentChamber: "commons",
      confidenceDesignation: { $exists: false },
    },
    {
      $set: {
        confidenceDesignation: {
          pmCharacterId: pmId,
          formedAt: gov.formedAt,
          formedTurn: gov.formedTurn,
          designatedAt: now,
        },
        updatedAt: now,
      },
    }
  );
  if (!updated.matchedCount) return { status: 409, body: { error: "The bill changed." } };
  return { status: 200, body: { message: "This bill is now a confidence matter." } };
}

export async function resolveConfidenceBillDefeat(db: Db, bill: Bill, now: Date) {
  const designation = bill.confidenceDesignation;
  if (!designation || bill.countryId !== "UK" || bill.currentChamber !== "commons") return;
  const gov = await getGovernmentFormationsCollection(db).findOneAndUpdate(
    {
      _id: "UK",
      status: "formed",
      pmCharacterId: designation.pmCharacterId,
      formedAt: designation.formedAt,
      formedTurn: designation.formedTurn,
    },
    { $inc: { billConfidenceRevision: 1 } },
    { returnDocument: "after" }
  );
  if (!gov) return;
  const { unformGovernmentAndVacatePM } = await import("@/lib/turn/parliamentaryGovernment");
  await unformGovernmentAndVacatePM(db, "UK", now, { reason: "no-confidence" });
  const pm = await charactersCollection(db).findOne(
    { _id: designation.pmCharacterId },
    { projection: { userId: 1 } }
  );
  if (pm?.userId)
    await afterCommit(db, () =>
      createNotifications([
        {
          userId: pm.userId,
          type: "system",
          title: "Government lost confidence",
          message: `The Commons defeated the confidence bill "${bill.title}". Your government has fallen.`,
          metadata: {
            billId: bill._id.toString(),
            recipientCharacterId: designation.pmCharacterId.toString(),
          },
        },
      ])
    );
}
