import type { Db } from "mongodb";
import type { Election } from "@/lib/db/types/election";
import type { State } from "@/lib/db/types/state";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { buildHuMixedPlan, type HuMixedPlan } from "./rules/mixedElectionPlan";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";

/** Return null until every regional race has finished and has a valid tally. */
export async function readHuMixedElectionPlan(db: Db, cycle: number): Promise<HuMixedPlan | null> {
  const [regions, elections] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "HU" }, { projection: { _id: 1, population: 1 } })
      .toArray(),
    electionsCollection(db)
      .find({ countryId: "HU", electionType: "nationalAssembly", cycle })
      .toArray(),
  ]);
  if (
    regions.length === 0 ||
    elections.length !== regions.length ||
    elections.some((election) => election.status !== "completed" && election.status !== "resolved")
  ) {
    return null;
  }
  const tallies = await electionVoteTalliesCollection(db)
    .find({ electionId: { $in: elections.map((election) => election._id) } })
    .toArray();
  const byElection = new Map(tallies.map((tally) => [tally.electionId.toString(), tally]));
  if (byElection.size !== elections.length) return null;
  const races = elections.map((election) => {
    const tally = byElection.get(election._id.toString())!;
    if (
      !tally.totalVotes ||
      !tally.candidateParties ||
      Object.values(tally.totalVotes).every((votes) => votes <= 0)
    )
      return null;
    return {
      electionId: election._id.toString(),
      regionId: election.state,
      constituencyVotes: tally.huConstituencyVotes,
      listVotes: tally.huListVotes,
      districtSlate: tally.huDistrictSlate,
      candidates: Object.entries(tally.totalVotes).map(([candidateId, votes]) => ({
        candidateId,
        partyId: tally.candidateParties[candidateId],
        votes,
      })),
    };
  });
  if (races.some((race) => race === null)) return null;
  return buildHuMixedPlan(
    regions.map((region) => ({ id: String(region._id), population: region.population })),
    races as NonNullable<(typeof races)[number]>[]
  );
}
