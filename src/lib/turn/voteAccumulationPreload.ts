import type { Db } from "mongodb";
import { ObjectId } from "mongodb";

import type { Election, ElectionCandidate, ExecutiveEndorsement } from "@/lib/db/types";
import type { VoteTurnMemo } from "@/lib/elections/engine/tallyManagement";
import {
  loadCandidateEnrichmentPreload,
  preloadEnrichmentParties,
} from "@/lib/elections/engine/candidateEnrichment";
import { preloadGovExecutiveApprovals } from "@/lib/elections/engine/govCoattail";
import { executiveEndorsementsCollection } from "@/lib/db/repositories/executiveEndorsements";

export async function hydrateVoteTurnMemo(
  db: Db,
  memo: VoteTurnMemo,
  candidates: ElectionCandidate[],
  electionIds: ObjectId[],
  elections: readonly Election[]
): Promise<void> {
  const regions = new Map(
    elections.map(
      ({ state, countryId }) =>
        [`${countryId ?? "US"}:${state}`, { countryId: countryId ?? "US", stateId: state }] as const
    )
  );
  const [candidatePreload, executiveEndorsements, governorApprovals, partiesByCountry] =
    await Promise.all([
      loadCandidateEnrichmentPreload(db, candidates, electionIds),
      electionIds.length > 0
        ? executiveEndorsementsCollection(db)
            .find({ electionId: { $in: electionIds }, isActive: true })
            .project<Pick<ExecutiveEndorsement, "electionId" | "candidateId">>({
              electionId: 1,
              candidateId: 1,
            })
            .toArray()
        : Promise.resolve([]),
      preloadGovExecutiveApprovals(db, [...regions.values()]),
      preloadEnrichmentParties(db, [...new Set(elections.map((e) => e.countryId ?? "US"))]),
    ]);

  // An empty set proves the sweep included this election and prevents a
  // per-election fallback query for races without active endorsements.
  const executiveByElection = new Map(
    electionIds.map((electionId) => [electionId.toString(), new Set<string>()])
  );
  for (const endorsement of executiveEndorsements) {
    const key = endorsement.electionId.toString();
    const ids = executiveByElection.get(key) ?? new Set<string>();
    ids.add(endorsement.candidateId.toString());
    executiveByElection.set(key, ids);
  }

  memo.govExecutiveByState = governorApprovals;
  memo.partiesByCountry = partiesByCountry;
  memo.candidatePreload = candidatePreload;
  memo.executiveEndorsedCandidateIdsByElection = executiveByElection;
}
