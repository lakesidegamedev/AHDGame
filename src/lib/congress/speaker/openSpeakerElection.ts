import type { Db } from "@/lib/mongodb";
import type { SpeakerElection, SpeakerNomination } from "@/lib/db/types/leadership";
import { getGameTime } from "@/lib/time/gameTime";
import { isLeadershipElectionClosed } from "@/lib/congress/leadershipElections";
import { speakerElectionsCollection } from "@/lib/db/repositories/speakerElections";
import { speakerNominationsCollection } from "@/lib/db/repositories/speakerNominations";

const ELECTION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Open a fresh 24h Speaker election to fill a vacant chair, unless one is already
 * live. Fails any dangling nominations and upserts the `speakerElections`
 * singleton into `voting`. Does NOT seed an incumbent nomination (the seat is
 * vacant). Shared by the vacancy auto-open path and the motion-to-vacate
 * resolver so the election lifecycle stays identical however the seat opened.
 *
 * @returns true if it opened an election, false if one was already running.
 */
export async function openSpeakerElection(db: Db, now: Date): Promise<boolean> {
  const gameTime = await getGameTime();
  const existing = await speakerElectionsCollection(db).findOne({ _id: "current" });
  if (
    existing?.status === "voting" &&
    !isLeadershipElectionClosed(existing, gameTime.currentTurn, gameTime.effectiveNow)
  ) {
    return false;
  }

  await speakerNominationsCollection(db).updateMany(
    { status: { $in: ["open", "voting"] } },
    { $set: { status: "failed", updatedAt: now } }
  );

  const endsAt = new Date(gameTime.effectiveNow.getTime() + ELECTION_DURATION_MS);
  const endsOnTurn = gameTime.currentTurn + ELECTION_DURATION_MS / 3_600_000;
  await speakerElectionsCollection(db).updateOne(
    { _id: "current" },
    {
      $set: {
        _id: "current",
        status: "voting",
        rejectionVotes: {},
        outcome: null,
        startedAt: now,
        endsAt,
        endsOnTurn,
        updatedAt: now,
      },
    },
    { upsert: true }
  );
  return true;
}
