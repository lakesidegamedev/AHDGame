import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const ELECTION_TRANSITION_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // The CPPCC ballot ranks active nominations and checks active filings by nominee.
  {
    collection: "cppccChairNominations",
    key: { status: 1, votesFor: -1 },
    options: { name: "cppccChairNominations_status_votesFor" },
  },
  {
    collection: "cppccChairNominations",
    key: { nomineeId: 1, status: 1 },
    options: { name: "cppccChairNominations_nominee_status" },
  },
  // Vacancy and filing jobs need the last seated count from either electoral system.
  {
    collection: "hu1991AssemblyCounts",
    key: { seatedAtTurn: -1 },
    options: {
      name: "hu1991AssemblyCounts_seatedAtTurn",
      partialFilterExpression: { seatedAtTurn: { $exists: true } },
    },
  },
  {
    collection: "hu2011AssemblyCounts",
    key: { seatedAtTurn: -1 },
    options: {
      name: "hu2011AssemblyCounts_seatedAtTurn",
      partialFilterExpression: { seatedAtTurn: { $exists: true } },
    },
  },
  // Constituency filing reads all locks held by one party in the election.
  {
    collection: "hu1991AssemblyFilingLocks",
    key: { electionId: 1, party: 1 },
    options: { name: "hu1991AssemblyFilingLocks_election_party" },
  },
  // A regular index includes unfinished jobs where the completion field is absent.
  {
    collection: "hu1991ConstituencyByElections",
    key: { completedAtTurn: 1, parentReceiptId: 1 },
    options: { name: "hu1991ConstituencyByElections_completion_parent" },
  },
  {
    collection: "hu1991ConstituencyByElections",
    key: { parentReceiptId: 1, generation: -1 },
    options: { name: "hu1991ConstituencyByElections_parent_generation" },
  },
  {
    collection: "hu2011ConstituencyByElections",
    key: { completedAtTurn: 1 },
    options: { name: "hu2011ConstituencyByElections_completedAtTurn" },
  },
  // Vacancy resolution replays replacements in order; the public list reads newest first.
  {
    collection: "hu1991ListReplacements",
    key: { parentReceiptId: 1, generation: 1, _id: 1 },
    options: { name: "hu1991ListReplacements_parent_generation_id" },
  },
  {
    collection: "hu1991ListReplacements",
    key: { createdAt: -1, generation: -1 },
    options: { name: "hu1991ListReplacements_createdAt_generation" },
  },
  // The NPCSC ballot ranks active nominations and checks active filings by nominee.
  {
    collection: "npcscChairNominations",
    key: { status: 1, votesFor: -1 },
    options: { name: "npcscChairNominations_status_votesFor" },
  },
  {
    collection: "npcscChairNominations",
    key: { nomineeId: 1, status: 1 },
    options: { name: "npcscChairNominations_nominee_status" },
  },
  // Seating resolves the latest revision by Duma root or by the full chamber pair.
  {
    collection: "russianAssemblySeatings",
    key: { countryId: 1, preset: 1, dumaRootCohortId: 1, revision: -1 },
    options: { name: "russianAssemblySeatings_country_preset_duma_revision" },
  },
  {
    collection: "russianAssemblySeatings",
    key: { countryId: 1, preset: 1, dumaRootCohortId: 1, councilRootCohortId: 1, revision: -1 },
    options: { name: "russianAssemblySeatings_country_preset_chambers_revision" },
  },
  // Council filings bind to the single opening for the ballot cohort.
  {
    collection: "russianCouncilElectionOpenings",
    key: { cohortId: 1 },
    options: {
      name: "russianCouncilElectionOpenings_cohort_unique",
      unique: true,
      background: true,
    },
  },
  // Each newest-result lookup merges the original cohort and its repeat generations.
  {
    collection: "russianCouncilElectionResults",
    key: { countryId: 1, cohortId: 1, preset: 1, generation: -1 },
    options: { name: "russianCouncilElectionResults_country_cohort_preset_generation" },
  },
  {
    collection: "russianCouncilElectionResults",
    key: { countryId: 1, rootCohortId: 1, preset: 1, generation: -1 },
    options: { name: "russianCouncilElectionResults_country_root_preset_generation" },
  },
  {
    collection: "russianDumaElectionResults",
    key: { countryId: 1, cohortId: 1, preset: 1, generation: -1 },
    options: { name: "russianDumaElectionResults_country_cohort_preset_generation" },
  },
  {
    collection: "russianDumaElectionResults",
    key: { countryId: 1, rootCohortId: 1, preset: 1, generation: -1 },
    options: { name: "russianDumaElectionResults_country_root_preset_generation" },
  },
  // The composition turn looks up open proposals for the current preset.
  {
    collection: "russianCouncilFormationProposals",
    key: { countryId: 1, preset: 1, status: 1 },
    options: { name: "russianCouncilFormationProposals_country_preset_status" },
  },
  // Seating and refresh read the full authority roster for the preset.
  {
    collection: "russianRegionalAuthorities",
    key: { countryId: 1, preset: 1 },
    options: { name: "russianRegionalAuthorities_country_preset" },
  },
  // The turn loads gathering and ballot-stage challenges for the country.
  {
    collection: "ukLeadershipChallenges",
    key: { countryId: 1, status: 1 },
    options: { name: "ukLeadershipChallenges_country_status" },
  },
  // The vacancy page loads live petitions nationally or by constituency.
  {
    collection: "ukRecallPetitions",
    key: { countryId: 1, status: 1, state: 1 },
    options: { name: "ukRecallPetitions_country_status_state" },
  },
  {
    collection: "ukRecallPetitions",
    key: { officialId: 1, status: 1 },
    options: { name: "ukRecallPetitions_official_status" },
  },
  // The count reads a whole cycle; list submissions match one party and Land.
  {
    collection: "landeslisten",
    key: { countryId: 1, cycle: 1, partyId: 1, landId: 1 },
    options: { name: "landeslisten_countryId_cycle_partyId_landId" },
  },
  // Date synchronization removes legacy snapshots for replaced elections.
  {
    collection: "primarySnapshot",
    key: { electionId: 1 },
    options: { name: "primarySnapshot_electionId" },
  },
  // Common queries locate a live vacancy, a constituency roster or an election assignment.
  {
    collection: "ukCommonsVacancies",
    key: { officialId: 1, status: 1 },
    options: { name: "ukCommonsVacancies_officialId_status" },
  },
  {
    collection: "ukCommonsVacancies",
    key: { countryId: 1, status: 1, state: 1 },
    options: { name: "ukCommonsVacancies_countryId_status_state" },
  },
  {
    collection: "ukCommonsVacancies",
    key: { electionId: 1, status: 1 },
    options: { name: "ukCommonsVacancies_electionId_status" },
  },
  {
    collection: "ukCommonsVacancies",
    key: { countryId: 1, vacatedTurn: 1, reason: 1 },
    options: { name: "ukCommonsVacancies_countryId_vacatedTurn_reason" },
  },
];

export async function seedElectionTransitionRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of ELECTION_TRANSITION_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
