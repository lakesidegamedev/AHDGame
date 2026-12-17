import { ObjectId, type Db } from "mongodb";
import { boundSession } from "@/lib/db/sessionDb";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { antitrustCourtCasesCollection } from "@/lib/db/repositories/antitrustCourtCases";
import { ANTITRUST_COURT_VOTING_TURNS, antitrustVotingOpen } from "./rules/case";
import type { CourtVote } from "./rules/vote";

export type AntitrustCourtCommandResult =
  { ok: true } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

export function attorneyGeneralCourtFilter(characterId: ObjectId) {
  return {
    countryId: "US" as const,
    positionId: "attorney_general" as const,
    characterId,
    isNPP: { $ne: true },
  };
}

export function antitrustCourtJusticeFilter(characterId: ObjectId) {
  return {
    countryId: "US" as const,
    justiceCharacterId: characterId,
    justiceMode: "character" as const,
  };
}

/** Caller must provide a turn-fenced economic transaction. */
export async function fileAntitrustCourtCase(
  db: Db,
  input: { characterId: ObjectId; respondentId: ObjectId; targetId: ObjectId; turn: number }
): Promise<AntitrustCourtCommandResult> {
  if (!boundSession(db)) throw new Error("Court filing requires a turn-fenced transaction");
  if (input.respondentId.equals(input.targetId))
    return { ok: false, status: 400, error: "Choose two different corporations." };
  const member = await cabinetMembersCollection(db).findOne(
    attorneyGeneralCourtFilter(input.characterId)
  );
  if (!member) return { ok: false, status: 403, error: "Only the Attorney General can file." };
  const respondent = await corporationsCollection(db).findOne({ _id: input.respondentId });
  const target = await corporationsCollection(db).findOne({ _id: input.targetId });
  if (!respondent || !target)
    return { ok: false, status: 404, error: "A corporation no longer exists." };
  if (
    !target.shareholders?.some((row) => row.corporationId?.equals(respondent._id) && row.shares > 0)
  )
    return { ok: false, status: 400, error: "The named holding could not be verified." };
  const cases = antitrustCourtCasesCollection(db);
  if (
    await cases.findOne({
      respondentId: respondent._id,
      targetId: target._id,
      status: { $in: ["pending", "ordered"] },
    })
  )
    return { ok: false, status: 409, error: "A case for this holding is already pending." };
  const fence = await cabinetMembersCollection(db).updateOne(
    { _id: member._id, characterId: input.characterId },
    { $inc: { antitrustFilingRevision: 1 } }
  );
  if (fence.matchedCount !== 1)
    return { ok: false, status: 409, error: "The Attorney General changed." };
  const now = new Date();
  await cases.insertOne({
    _id: new ObjectId(),
    respondentId: respondent._id,
    respondentName: respondent.name,
    targetId: target._id,
    targetName: target.name,
    filedByCharacterId: input.characterId,
    openedTurn: input.turn,
    decideByTurn: input.turn + ANTITRUST_COURT_VOTING_TURNS,
    status: "pending",
    votes: {},
    createdAt: now,
    updatedAt: now,
  });
  return { ok: true };
}

/** Caller must provide a turn-fenced economic transaction. */
export async function voteOnAntitrustCourtCase(
  db: Db,
  input: { characterId: ObjectId; caseId: ObjectId; turn: number; vote: CourtVote }
): Promise<AntitrustCourtCommandResult> {
  if (!boundSession(db)) throw new Error("Court vote requires a turn-fenced transaction");
  const seat = await supremeCourtSeatsCollection(db).findOne(
    antitrustCourtJusticeFilter(input.characterId)
  );
  if (!seat?.seatedAt) return { ok: false, status: 403, error: "Only a seated Justice can vote." };
  const cases = antitrustCourtCasesCollection(db);
  const courtCase = await cases.findOne({ _id: input.caseId, status: "pending" });
  if (!courtCase) return { ok: false, status: 404, error: "Case not found." };
  if (!antitrustVotingOpen(courtCase.openedTurn, input.turn))
    return { ok: false, status: 409, error: "Voting has ended." };
  const seatFence = await supremeCourtSeatsCollection(db).updateOne(
    { _id: seat._id, justiceCharacterId: input.characterId, seatedAt: seat.seatedAt },
    { $inc: { antitrustVoteRevision: 1 } }
  );
  if (seatFence.matchedCount !== 1)
    return { ok: false, status: 409, error: "The Justice's seat changed." };
  const updated = await cases.updateOne(
    { _id: courtCase._id, status: "pending", decideByTurn: { $gt: input.turn } },
    {
      $set: {
        [`votes.${seat.seatNumber}`]: {
          characterId: input.characterId,
          tenureId: seat.seatedAt.toISOString(),
          vote: input.vote,
        },
        updatedAt: new Date(),
      },
    }
  );
  if (updated.matchedCount !== 1) return { ok: false, status: 409, error: "Voting has ended." };
  return { ok: true };
}
