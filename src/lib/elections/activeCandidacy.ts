import type { Db, ObjectId } from "mongodb";
import type { Election, ElectionCandidate } from "@/lib/db/types";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";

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
  if ((a.countryId ?? "US") !== "US" || (b.countryId ?? "US") !== "US") return false;
  const president = a.electionType === "president" ? a : b.electionType === "president" ? b : null;
  const senate = a.electionType === "senate" ? a : b.electionType === "senate" ? b : null;
  if (!president || !senate || president === senate) return false;
  if (president.status !== "active" && president.status !== "upcoming") return false;
  if (typeof president.primaryEndTurn === "number")
    return clock.currentTurn < president.primaryEndTurn;
  return president.primaryEndTime != null && clock.now < new Date(president.primaryEndTime);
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

  for (const cand of relevant) {
    const election = electionById.get(cand.electionId.toHexString());
    if (
      election &&
      electionStatusBlocksFurtherEntry(election.status) &&
      !(entry && canShareUsSenateAndPresidentialPrimary(election, entry.election, entry))
    ) {
      return { candidate: cand, election };
    }
  }
  return null;
}
