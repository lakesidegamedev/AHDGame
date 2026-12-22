/**
 * Updates politician page (election history) when an election resolves.
 * Called from election resolution after winners/losers are determined.
 */
import { ObjectId, type AnyBulkWriteOperation } from "mongodb";
import type { Db } from "mongodb";
import type { Election } from "@/lib/db/types/election";
import type {
  PoliticianOverride,
  PoliticianElectionEntry,
} from "@/lib/db/types/politicianOverride";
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

  const nonNppCandidates = candidates.filter((cand) => !cand.isNPP && cand.characterId);
  if (nonNppCandidates.length === 0) return;

  const countryId = election.countryId ?? "US";
  const partySeqIds = Array.from(
    new Set(
      nonNppCandidates.map((cand) => Number(cand.party)).filter((seqId) => Number.isFinite(seqId))
    )
  );
  const parties =
    partySeqIds.length > 0
      ? await politicalPartiesCollection(db)
          .find(
            { countryId, sequentialId: { $in: partySeqIds } },
            { projection: { sequentialId: 1, name: 1 } }
          )
          .toArray()
      : [];
  const partyNameBySeqId = new Map(parties.map((p) => [p.sequentialId, p.name]));

  const politicianIds = Array.from(
    new Set(nonNppCandidates.map((cand) => cand.characterId!.toString()))
  );
  const existingOverrides = await politicianOverridesCollection(db)
    .find({ politicianId: { $in: politicianIds } })
    .toArray();
  const overrideByPoliticianId = new Map<string, PoliticianOverride>(
    existingOverrides.map((doc) => [doc.politicianId, doc])
  );
  const insertedByPoliticianId = new Map<string, PoliticianOverride>();
  const overrideOps: AnyBulkWriteOperation<PoliticianOverride>[] = [];

  for (const cand of nonNppCandidates) {
    const politicianId = cand.characterId!.toString();

    const votes = tally?.totalVotes[cand._id.toString()] ?? 0;
    const votesPct = totalVotes > 0 ? (votes / totalVotes) * 100 : 0;
    const seats = isMultiSeat ? (seatsEstimate[cand._id.toString()] ?? 0) : 0;
    const won = isMultiSeat ? seats > 0 : winnerIds.has(cand._id.toString());

    // Parties are uniquely identified by (sequentialId, countryId).
    // cand.party stores the sequentialId as a string.
    const candPartySeqId = Number(cand.party);
    const partyName =
      (Number.isFinite(candPartySeqId) ? partyNameBySeqId.get(candPartySeqId) : undefined) ??
      cand.party;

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

    const existing =
      overrideByPoliticianId.get(politicianId) ?? insertedByPoliticianId.get(politicianId);
    const history = existing?.electionHistory ?? [];
    const updated = [entry, ...history.filter((e) => e.electionId !== entry.electionId)];

    if (existing && !insertedByPoliticianId.has(politicianId)) {
      existing.electionHistory = updated;
      overrideOps.push({
        updateOne: {
          filter: { politicianId },
          update: { $set: { electionHistory: updated, updatedAt: now } },
        },
      });
    } else if (insertedByPoliticianId.has(politicianId)) {
      insertedByPoliticianId.get(politicianId)!.electionHistory = updated;
    } else {
      const doc = {
        politicianId,
        electionHistory: updated,
        updatedAt: now,
      } as PoliticianOverride;
      insertedByPoliticianId.set(politicianId, doc);
      overrideOps.push({ insertOne: { document: doc } });
    }
  }

  if (overrideOps.length > 0) {
    await politicianOverridesCollection(db).bulkWrite(overrideOps);
  }
}
