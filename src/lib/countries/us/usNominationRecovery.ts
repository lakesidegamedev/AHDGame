import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { DEFAULT_DURATIONS } from "@/lib/constants/electionDurations";
import { turnToWallClock } from "@/lib/elections/canonicalCycle";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/** Keep unfinished paired nominations retryable without certifying an empty general. */
export async function recoverUsNominationWindows(
  db: Db,
  now: Date,
  currentTurn: number | undefined,
  ids?: ObjectId[]
): Promise<void> {
  const elections = (
    await electionsCollection(db)
      .find({
        ...(ids ? { _id: { $in: ids } } : {}),
        $or: [
          { countryId: COUNTRY_CONFIGS.US.id },
          { countryId: { $exists: false } },
          { countryId: { $type: "null" } },
        ],
        electionType: "president",
        usDualNominationPending: true,
        status: { $in: ["active", "upcoming", "completed"] },
      })
      .toArray()
  ).filter((election) => election.usDualNominationPending === true);
  if (!elections.length) return;
  if (currentTurn === undefined) {
    const state = await gameStateCollection(db).findOne({ _id: "current" });
    currentTurn = state?.processingTargetTurn ?? state?.currentTurn;
    if (typeof currentTurn !== "number")
      throw new Error("Cannot recover nomination without a turn clock");
  }
  const electionIds = elections.map((election) => election._id);
  const [candidates, tallies] = await Promise.all([
    electionCandidatesCollection(db)
      .find(
        {
          electionId: { $in: electionIds },
          status: "active",
        },
        { projection: { electionId: 1 } }
      )
      .toArray(),
    electionVoteTalliesCollection(db)
      .find(
        { electionId: { $in: electionIds } },
        { projection: { electionId: 1, primaryResults: 1, finalized: 1 } }
      )
      .toArray(),
  ]);
  const active = new Set(candidates.map((candidate) => candidate.electionId.toString()));
  const tallyMap = new Map(tallies.map((tally) => [tally.electionId.toString(), tally]));
  const ops: AnyBulkWriteOperation<Document>[] = [];
  for (const election of elections) {
    const tally = tallyMap.get(election._id.toString());
    if (tally?.finalized) continue;
    if (tally?.primaryResults || !active.has(election._id.toString())) {
      ops.push({
        updateOne: {
          filter: { _id: election._id, usDualNominationPending: true },
          update: { $unset: { usDualNominationPending: "" } },
        },
      });
      continue;
    }
    const due =
      typeof election.endTurn === "number"
        ? currentTurn >= election.endTurn
        : !!election.endTime && now >= new Date(election.endTime);
    if (!due && election.status !== "completed") continue;
    const duration =
      typeof election.usDualGeneralDurationTurns === "number" &&
      election.usDualGeneralDurationTurns > 0
        ? election.usDualGeneralDurationTurns
        : typeof election.endTurn === "number" && typeof election.primaryEndTurn === "number"
          ? Math.max(1, election.endTurn - election.primaryEndTurn)
          : DEFAULT_DURATIONS.president.generalDurationHours;
    const endTurn = currentTurn + duration;
    ops.push({
      updateOne: {
        filter: {
          _id: election._id,
          status: election.status,
          usDualNominationPending: true,
          endTurn: election.endTurn ?? null,
          endTime: election.endTime ?? null,
          primaryEndTurn: election.primaryEndTurn ?? null,
          primaryEndTime: election.primaryEndTime ?? null,
        },
        update: {
          $set: {
            status: "active",
            endTurn,
            endTime: turnToWallClock(endTurn, now, currentTurn),
            usDualGeneralDurationTurns: duration,
            updatedAt: now,
          },
        },
      },
    });
  }
  if (ops.length) {
    const result = await electionsCollection<Document>(db).bulkWrite(ops);
    if (result.matchedCount !== ops.length)
      throw new Error("Nomination recovery raced an election change");
  }
}
