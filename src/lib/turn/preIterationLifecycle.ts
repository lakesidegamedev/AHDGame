import { supportsNoStartingParties } from "@/lib/admin/startingPartiesPresets";
import type { Db } from "mongodb";
import { invalidateGameTimeCache } from "@/lib/time/gameTime";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";

/*
 * Detect completion of the pre-iteration founding phase and end it.
 *
 * The founding phase spawns one cycle-0 race per in-scope seat. It is complete
 * once every founding race has resolved: no active/upcoming cycle-0 races
 * remain, and at least one has resolved (guards the first turn).
 *
 * On completion: clear preIteration.active, stamp completedTurn, stamp
 * preIterationTurns = newTurn - 1 so the calendar resumes at turn 1 next turn
 * and canonical anchors shift to preserve the historical mapping, then
 * invalidate the game-time cache.
 *
 * The DB flip happens here but the current in-memory gameState still reads
 * active: true, so cycle-1 spawns wait one turn until the offset lands. Runs
 * after election resolution and government formation; no-op when inactive.
 */
export async function detectPreIterationComplete(
  db: Db,
  newTurn: number
): Promise<{ completed: boolean }> {
  const gameState = await (
    await getGameStateCollection(db)
  ).findOne(
    { _id: "current" },
    { projection: { preIteration: 1, preset: 1, startingPartiesMode: 1 } }
  );
  if (!gameState?.preIteration?.active) return { completed: false };

  const elections = await getElectionsCollection(db);
  const [pending, resolvedElections] = await Promise.all([
    elections.countDocuments({ cycle: 0, status: { $in: ["active", "upcoming"] } }),
    elections
      .find(
        { cycle: 0, status: { $in: ["completed", "resolved"] } },
        { projection: { _id: 1, status: 1, primaryEndTime: 1 } }
      )
      .toArray(),
  ]);

  // Still campaigning, or founding races not spawned yet — keep the pin.
  if (pending > 0 || resolvedElections.length === 0) return { completed: false };

  // A resolver can defensively close an election with no candidates or votes.
  // That must not make a vacant founding world look complete. Check coverage in
  // two batched queries only when every race has otherwise finished.
  const resolvedIds = resolvedElections.map((election) => election._id);
  const [candidateCoverage, tallyCoverage] = await Promise.all([
    electionCandidatesCollection<Document>(db)
      .aggregate([
        { $match: { electionId: { $in: resolvedIds } } },
        { $group: { _id: "$electionId", candidates: { $sum: 1 } } },
      ])
      .toArray(),
    electionVoteTalliesCollection<Document>(db)
      .aggregate([
        {
          $match: {
            electionId: { $in: resolvedIds },
            $expr: {
              $gt: [
                {
                  $sum: {
                    $map: {
                      input: { $objectToArray: { $ifNull: ["$totalVotes", {}] } },
                      in: "$$this.v",
                    },
                  },
                },
                0,
              ],
            },
          },
        },
        { $group: { _id: "$electionId", tallies: { $sum: 1 } } },
      ])
      .toArray(),
  ]);
  const candidatesByElection = new Set(
    candidateCoverage.map((row) => String((row as { _id: unknown })._id))
  );
  const talliesByElection = new Set(
    tallyCoverage.map((row) => String((row as { _id: unknown })._id))
  );
  // A resolved race can also legitimately end with no tally when every
  // candidate withdrew by the close of the primary: there was no general
  // ballot to count (for example an appointed or one-party council whose
  // nominees all stand down at the primary deadline). Check candidates only
  // for races that actually lack a vote tally.
  const missingTallyElections = resolvedElections.filter(
    (election) => !talliesByElection.has(String(election._id))
  );
  const emptyGeneralBallotIds = new Set<string>();
  if (missingTallyElections.length > 0) {
    const missingIds = missingTallyElections.map((election) => election._id);
    const missingCandidates = await electionCandidatesCollection<Document>(db)
      .find(
        { electionId: { $in: missingIds } },
        { projection: { electionId: 1, status: 1, withdrawnAt: 1 } }
      )
      .toArray();
    const candidatesByElectionId = new Map<
      string,
      Array<{ status?: unknown; withdrawnAt?: Date | null }>
    >();
    for (const candidate of missingCandidates) {
      const key = String((candidate as Document).electionId);
      const list = candidatesByElectionId.get(key) ?? [];
      list.push(candidate as { status?: unknown; withdrawnAt?: Date | null });
      candidatesByElectionId.set(key, list);
    }
    for (const election of missingTallyElections) {
      if (election.status !== "resolved") continue;
      if (!election.primaryEndTime) continue;
      const primaryEndMs = new Date(election.primaryEndTime).getTime();
      if (!Number.isFinite(primaryEndMs)) continue;
      const candidates = candidatesByElectionId.get(String(election._id)) ?? [];
      if (candidates.length === 0) continue;
      const allWithdrawnBeforeGeneral = candidates.every((candidate) => {
        if (candidate.status !== "withdrawn") return false;
        if (!candidate.withdrawnAt) return false;
        const withdrawnMs = new Date(candidate.withdrawnAt).getTime();
        return Number.isFinite(withdrawnMs) && withdrawnMs <= primaryEndMs + 60_000;
      });
      if (allWithdrawnBeforeGeneral) emptyGeneralBallotIds.add(String(election._id));
    }
  }

  const partylessStart =
    supportsNoStartingParties(gameState.preset) && gameState.startingPartiesMode === "none";
  const incomplete = resolvedElections.some((election) => {
    const id = String(election._id);
    const hasCandidates = candidatesByElection.has(id);
    const hasVotes = talliesByElection.has(id);
    if (hasCandidates && hasVotes) return false;
    if (emptyGeneralBallotIds.has(id)) return false;
    // A playerless partyless founding can legitimately have no candidacy for a
    // race such as the US presidency, where NPP entry is barred. Only a
    // terminally resolved, truly empty ballot may complete without coverage.
    return !(partylessStart && election.status === "resolved" && !hasCandidates && !hasVotes);
  });
  if (incomplete) {
    return { completed: false };
  }

  await (
    await getGameStateCollection(db)
  ).updateOne(
    { _id: "current" },
    {
      $set: {
        "preIteration.active": false,
        "preIteration.completedTurn": newTurn,
        preIterationTurns: Math.max(0, newTurn - 1),
        updatedAt: new Date(),
      },
    }
  );
  invalidateGameTimeCache();
  return { completed: true };
}
