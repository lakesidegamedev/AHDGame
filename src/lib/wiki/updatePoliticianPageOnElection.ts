/**
 * Updates politician page (election history) when an election resolves.
 * Called from election resolution after winners/losers are determined.
 */
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { PoliticalParty } from "@/lib/db/types/party";
import type {
  PoliticianOverride,
  PoliticianElectionEntry,
} from "@/lib/db/types/politicianOverride";
import type { State } from "@/lib/db/types/state";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { formatElectionTypeLabel, MULTI_SEAT_TYPES } from "@/lib/utils/electionLabels";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { politicianOverridesCollection } from "@/lib/db/repositories/politicianOverrides";

export async function updatePoliticianPagesAfterElection(
  db: Db,
  election: Election,
  candidateIds: string[],
  tally: ElectionVoteTally | null,
  winnerIds: Set<string>,
  loserIds: Set<string>,
  seatsEstimate: Record<string, number>,
  now: Date
): Promise<void> {
  if (election.status !== "completed") return;

  const candidates = await electionCandidatesCollection(db)
    .find({ _id: { $in: candidateIds.map((id) => new ObjectId(id)) } })
    .toArray();

  const totalVotes = tally ? Object.values(tally.totalVotes).reduce((s, v) => s + v, 0) : 0;
  const state = election.state
    ? await statesCollection(db).findOne({ _id: election.state, countryId: election.countryId })
    : null;
  const stateName =
    state?.name ??
    (countryHasFeature("usLib", election.state) ? "United States" : (election.state ?? "Unknown"));
  const year = election.endTime
    ? new Date(election.endTime).getFullYear()
    : new Date().getFullYear();
  const officeLabel = `${formatElectionTypeLabel(election.electionType, election.countryId)} (${stateName})`;
  const isMultiSeat = MULTI_SEAT_TYPES.has(election.electionType);

  for (const cand of candidates) {
    if (cand.isNPP) continue;
    const politicianId = cand.characterId?.toString();
    if (!politicianId) continue;

    const votes = tally?.totalVotes[cand._id.toString()] ?? 0;
    const votesPct = totalVotes > 0 ? (votes / totalVotes) * 100 : 0;
    const seats = isMultiSeat ? (seatsEstimate[cand._id.toString()] ?? 0) : 0;
    const won = isMultiSeat ? seats > 0 : winnerIds.has(cand._id.toString());

    // Parties are uniquely identified by (sequentialId, countryId).
    // cand.party stores the sequentialId as a string.
    const candPartySeqId = Number(cand.party);
    const party = Number.isFinite(candPartySeqId)
      ? await politicalPartiesCollection(db).findOne({
          sequentialId: candPartySeqId,
          countryId: election.countryId ?? "US",
        })
      : null;
    const partyName = party?.name ?? cand.party;

    const entry: PoliticianElectionEntry = {
      electionId: election._id.toString(),
      electionType: election.electionType,
      state: election.state,
      stateName,
      year,
      result: won ? "won" : "lost",
      votes,
      votesPct,
      party: partyName,
      officeLabel,
      completedAt: election.endTime ?? now,
    };

    const existing = await politicianOverridesCollection(db).findOne({ politicianId });
    const history = existing?.electionHistory ?? [];
    const updated = [entry, ...history.filter((e) => e.electionId !== entry.electionId)];

    if (existing) {
      await politicianOverridesCollection(db).updateOne(
        { politicianId },
        { $set: { electionHistory: updated, updatedAt: now } }
      );
    } else {
      await politicianOverridesCollection(db).insertOne({
        politicianId,
        electionHistory: updated,
        updatedAt: now,
      } as PoliticianOverride);
    }
  }
}
