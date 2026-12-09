import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import type { AnyBulkWriteOperation, Db, Document, ObjectId } from "mongodb";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * While an election is `completed`, general resolution may not have run yet — candidates
 * stay `active` until `resolveGeneralElections` withdraws them. Entry checks must treat
 * `completed` like `active`/`upcoming` for conflict detection; otherwise players can
 * double-enter during the completion window (e.g. president + house).
 */
const BLOCKING_ELECTION_STATUSES = new Set<Election["status"]>(["upcoming", "active", "completed"]);

export function electionStatusBlocksFurtherEntry(status: Election["status"]): boolean {
  return BLOCKING_ELECTION_STATUSES.has(status);
}

export function canShareUsSenateAndPresidentialPrimary(
  a: Election,
  b: Election,
  clock: { currentTurn: number; now: Date }
): boolean {
  if (
    (a.countryId ?? COUNTRY_CONFIGS.US.id) !== COUNTRY_CONFIGS.US.id ||
    (b.countryId ?? COUNTRY_CONFIGS.US.id) !== COUNTRY_CONFIGS.US.id
  )
    return false;
  const president = a.electionType === "president" ? a : b.electionType === "president" ? b : null;
  const senate = a.electionType === "senate" ? a : b.electionType === "senate" ? b : null;
  if (!president || !senate || president === senate) return false;
  if (president.status !== "active" && president.status !== "upcoming") return false;
  const boundary =
    typeof president.primaryEndTurn === "number"
      ? `turn:${president.primaryEndTurn}`
      : `time:${new Date(president.primaryEndTime ?? 0).toISOString()}`;
  if (president.usPrimaryNomination?.boundary === boundary) return false;
  if (typeof president.primaryEndTurn === "number")
    return clock.currentTurn < president.primaryEndTurn;
  return president.primaryEndTime != null && clock.now < new Date(president.primaryEndTime);
}

async function nominatedPresidents(
  db: Db,
  elections: Election[],
  entry: { election: Election; currentTurn: number; now: Date } | undefined
): Promise<Set<string>> {
  if (!entry) return new Set();
  const ids = elections
    .filter((election) => canShareUsSenateAndPresidentialPrimary(election, entry.election, entry))
    .map((election) => (election.electionType === "president" ? election._id : entry.election._id));
  if (!ids.length) return new Set();
  const tallies = await electionVoteTalliesCollection<Document>(db)
    .find(
      { electionId: { $in: ids }, primaryResults: { $exists: true, $ne: null } },
      { projection: { electionId: 1 } }
    )
    .toArray();
  return new Set(tallies.map((tally) => tally.electionId.toString()));
}

/**
 * Returns an active player candidacy in a non-terminal election, optionally excluding one
 * election (e.g. the race the player is trying to enter).
 */
export async function findBlockingActiveCandidacy(
  db: Db,
  characterId: ObjectId,
  excludeElectionId?: ObjectId,
  entry?: { election: Election; currentTurn: number; now: Date }
): Promise<{ candidate: ElectionCandidate; election: Election } | null> {
  const candidates = await electionCandidatesCollection(db)
    .find({ characterId, status: "active" })
    .toArray();

  const relevant = excludeElectionId
    ? candidates.filter((c) => !c.electionId.equals(excludeElectionId))
    : candidates;

  if (relevant.length === 0) return null;

  // Single batched query instead of N individual findOne calls.
  const elections = await electionsCollection(db)
    .find({ _id: { $in: relevant.map((c) => c.electionId) } })
    .toArray();
  const electionById = new Map(elections.map((e) => [e._id.toHexString(), e]));
  const nominated = await nominatedPresidents(db, elections, entry);
  const compatible =
    entry &&
    elections.some((election) =>
      canShareUsSenateAndPresidentialPrimary(election, entry.election, entry)
    );
  const enabled =
    compatible &&
    (
      await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { usDualCandidacyEnabled: 1 } }
      )
    )?.usDualCandidacyEnabled === true;

  for (const cand of relevant) {
    const election = electionById.get(cand.electionId.toHexString());
    if (!election || !electionStatusBlocksFurtherEntry(election.status)) continue;
    if (entry && canShareUsSenateAndPresidentialPrimary(election, entry.election, entry)) {
      const president = election.electionType === "president" ? election : entry.election;
      if (enabled && !nominated.has(president._id.toString()) && !cand.presidentialNomineeAt)
        continue;
    }
    return { candidate: cand, election };
  }
  return null;
}

/** Promote a compatible legacy row to the two-index guard before a second filing. */
export async function prepareCompatibleLegacyCandidacy(
  db: Db,
  characterId: ObjectId,
  entry: { election: Election; currentTurn: number; now: Date }
): Promise<boolean> {
  const rows = await electionCandidatesCollection(db)
    .find({ characterId, status: "active", electionId: { $ne: entry.election._id } })
    .toArray();
  if (!rows.length) return true;
  const elections = await electionsCollection(db)
    .find({ _id: { $in: rows.map((row) => row.electionId) } })
    .toArray();
  const byId = new Map(elections.map((election) => [election._id.toString(), election]));
  const nominated = await nominatedPresidents(db, elections, entry);
  const enabled =
    (
      await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { usDualCandidacyEnabled: 1 } }
      )
    )?.usDualCandidacyEnabled === true;
  const writes: AnyBulkWriteOperation<Document>[] = [];
  for (const row of rows) {
    const election = byId.get(row.electionId.toString());
    if (!election || !electionStatusBlocksFurtherEntry(election.status)) continue;
    if (!enabled || !canShareUsSenateAndPresidentialPrimary(election, entry.election, entry))
      return false;
    const president = election.electionType === "president" ? election : entry.election;
    if (nominated.has(president._id.toString())) return false;
    const kind = election.electionType === "senate" ? "us_senate" : "us_presidential_primary";
    writes.push({
      updateOne: {
        filter: {
          _id: row._id,
          status: "active",
          candidacyException: { $in: [null, kind] },
          ...(kind === "us_presidential_primary" ? { presidentialNomineeAt: null } : {}),
        },
        update: { $set: { candidacyException: kind } },
      },
    });
  }
  if (!writes.length) return true;
  const result = await electionCandidatesCollection<Document>(db).bulkWrite(writes);
  return result.matchedCount === writes.length;
}
