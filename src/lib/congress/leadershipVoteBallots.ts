import { withSessionDb } from "@/lib/db/sessionDb";
import { ObjectId, type Db } from "mongodb";

import { speakerElectionsCollection } from "@/lib/db/repositories/speakerElections";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

type BallotCollectionName =
  "speakerLeadershipBallots" | "houseLeadershipBallots" | "senateLeadershipBallots";

type NominationCollectionName =
  "speakerNominations" | "houseLeadershipNominations" | "senateLeadershipNominations";

interface LeadershipVoteBallot {
  _id: ObjectId;
  role?: string;
  voterCharacterId: ObjectId;
  nominationId: ObjectId;
  ballotToken: string;
  createdAt: Date;
  updatedAt: Date;
}

import { SPEAKER_REJECTION_ID } from "@/lib/congress/speaker/ballotOptions";

const ACTIVE_STATUSES = ["open", "voting"] as const;

function officeTypeForBallotCollection(
  ballotCollectionName: BallotCollectionName
): "house" | "senate" {
  return ballotCollectionName === "senateLeadershipBallots" ? "senate" : "house";
}

async function seatWeightForCharacter(
  db: Db,
  voterCharacterId: ObjectId,
  officeType: "house" | "senate"
): Promise<number> {
  const official = await electedOfficialsCollection(db).findOne(
    { characterId: voterCharacterId, officeType, countryId: "US" },
    { projection: { seatsHeld: 1 } }
  );
  return official?.seatsHeld ?? 1;
}

export class SpeakerElectionChangedError extends Error {
  constructor() {
    super("Speaker election has ended or changed");
  }
}

export async function castLeadershipVoteBallot(
  db: Db,
  options: LeadershipBallotInput
): Promise<{ previousNominationId: ObjectId | null }> {
  return withSessionDb(db, (db) => settleLeadershipVoteBallot(db, options));
}

type LeadershipBallotInput = {
  ballotCollectionName: BallotCollectionName;
  nominationCollectionName: NominationCollectionName;
  nominationId: ObjectId;
  voterCharacterId: ObjectId;
  role?: string;
  now: Date;
  ballotToken?: string;
  speakerElectionStartedAt?: Date;
};

async function settleLeadershipVoteBallot(
  db: Db,
  {
    ballotCollectionName,
    nominationCollectionName,
    nominationId,
    voterCharacterId,
    role,
    now,
    ballotToken: providedBallotToken,
    speakerElectionStartedAt,
  }: LeadershipBallotInput
): Promise<{ previousNominationId: ObjectId | null }> {
  const ballotCollection = db.collection<LeadershipVoteBallot>(ballotCollectionName);
  const nominationCollection = db.collection(nominationCollectionName);
  const ballotToken = providedBallotToken ?? new ObjectId().toString();
  const voteField = `votes.${voterCharacterId.toString()}`;
  const ballotFilter = role ? { role, voterCharacterId } : { voterCharacterId };
  const nominationScope = role ? { role } : {};
  const seatWeight = await seatWeightForCharacter(
    db,
    voterCharacterId,
    officeTypeForBallotCollection(ballotCollectionName)
  );

  const isSpeaker = ballotCollectionName === "speakerLeadershipBallots";
  if (isSpeaker) {
    if (!speakerElectionStartedAt) throw new Error("Speaker election start is required");
    const election = await speakerElectionsCollection(db).updateOne(
      { _id: "current", status: "voting", startedAt: speakerElectionStartedAt },
      { $set: { updatedAt: now } }
    );
    if (!election.matchedCount) throw new SpeakerElectionChangedError();
  }

  const previousBallot = await ballotCollection.findOneAndUpdate(
    ballotFilter,
    {
      $set: {
        nominationId,
        ballotToken,
        updatedAt: now,
      },
      $setOnInsert: {
        voterCharacterId,
        ...(role ? { role } : {}),
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: "before" }
  );

  const previousNominationId = previousBallot?.nominationId ?? null;
  const isRejection = isSpeaker && nominationId.toHexString() === SPEAKER_REJECTION_ID;
  if (isSpeaker && previousNominationId?.toHexString() === SPEAKER_REJECTION_ID && !isRejection) {
    await speakerElectionsCollection(db).updateOne(
      { _id: "current", status: "voting" },
      { $unset: { [`rejectionVotes.${voterCharacterId.toString()}`]: "" } }
    );
  }
  if (previousNominationId && !previousNominationId.equals(nominationId)) {
    await nominationCollection.updateOne(
      {
        _id: previousNominationId,
        ...nominationScope,
        status: { $in: [...ACTIVE_STATUSES] },
        [voteField]: { $exists: true },
      },
      {
        $unset: { [voteField]: "" },
        $inc: { votesFor: -seatWeight },
        $set: { updatedAt: now },
      }
    );
  }

  const currentBallot = await ballotCollection.findOne(ballotFilter, {
    projection: { ballotToken: 1, nominationId: 1 },
  });
  if (
    !currentBallot ||
    currentBallot.ballotToken !== ballotToken ||
    !currentBallot.nominationId.equals(nominationId)
  ) {
    return { previousNominationId };
  }

  if (isRejection) {
    await speakerElectionsCollection(db).updateOne(
      { _id: "current", status: "voting" },
      { $set: { [`rejectionVotes.${voterCharacterId.toString()}`]: "for" } }
    );
    return { previousNominationId };
  }

  await nominationCollection.updateOne(
    {
      _id: nominationId,
      ...nominationScope,
      status: { $in: [...ACTIVE_STATUSES] },
      [voteField]: { $exists: false },
    },
    {
      $set: {
        [voteField]: "for",
        status: "voting",
        updatedAt: now,
      },
      $inc: { votesFor: seatWeight },
    }
  );

  return { previousNominationId };
}
