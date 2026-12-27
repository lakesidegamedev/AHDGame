import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const GOVERNMENT_LIFECYCLE_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Leadership is loaded by office role, holder and country on separate surfaces.
  {
    collection: "congressLeaders",
    key: { role: 1 },
    options: { name: "congressLeaders_role" },
  },
  {
    collection: "congressLeaders",
    key: { characterId: 1 },
    options: { name: "congressLeaders_characterId" },
  },
  {
    collection: "congressLeaders",
    key: { countryId: 1 },
    options: { name: "congressLeaders_countryId" },
  },
  // Country lookups resolve the current leader or the latest row; mortality uses the NPP id.
  {
    collection: "countryLeaderStates",
    key: { countryId: 1, updatedAt: -1 },
    options: { name: "countryLeaderStates_countryId_updatedAt" },
  },
  {
    collection: "countryLeaderStates",
    key: { countryId: 1, leaderCharacterId: 1 },
    options: { name: "countryLeaderStates_countryId_leaderCharacterId" },
  },
  {
    collection: "countryLeaderStates",
    key: { countryId: 1, governingPartyId: 1 },
    options: { name: "countryLeaderStates_countryId_governingPartyId" },
  },
  {
    collection: "countryLeaderStates",
    key: { leaderNppId: 1 },
    options: { name: "countryLeaderStates_leaderNppId" },
  },
  // Country identity loads overrides independently of conversion and regime sweeps.
  {
    collection: "countryState",
    key: { displayNameOverride: 1 },
    options: { name: "countryState_displayNameOverride", sparse: true },
  },
  {
    collection: "countryState",
    key: { flagEmojiOverride: 1 },
    options: { name: "countryState_flagEmojiOverride", sparse: true },
  },
  {
    collection: "countryState",
    key: { governmentType: 1 },
    options: { name: "countryState_governmentType" },
  },
  {
    collection: "countryState",
    key: { "pendingPostConversionElection.atTurn": 1 },
    options: { name: "countryState_postConversionElectionTurn", sparse: true },
  },
  {
    collection: "governmentFormationVotes",
    key: { "nominees.nomineeCharacterId": 1 },
    options: { name: "governmentFormationVotes_nomineeCharacterId" },
  },
  // Public pages and turn sweeps read formations by country or by status.
  {
    collection: "governmentFormations",
    key: { countryId: 1 },
    options: { name: "governmentFormations_countryId" },
  },
  {
    collection: "governmentFormations",
    key: { status: 1 },
    options: { name: "governmentFormations_status" },
  },
  {
    collection: "governmentFormations",
    key: { activeVoteId: 1 },
    options: { name: "governmentFormations_activeVoteId" },
  },
  {
    collection: "governmentFormations",
    key: { succession: 1 },
    options: { name: "governmentFormations_succession", sparse: true },
  },
  // Resignations and succession updates select formations by the current holder.
  {
    collection: "governmentFormations",
    key: { pmCharacterId: 1 },
    options: { name: "governmentFormations_pmCharacterId" },
  },
  {
    collection: "governmentFormations",
    key: { pmNppId: 1 },
    options: { name: "governmentFormations_pmNppId" },
  },
  {
    collection: "governmentFormations",
    key: { presidentNppId: 1 },
    options: { name: "governmentFormations_presidentNppId" },
  },
  {
    collection: "governmentFormations",
    key: { hosNppId: 1 },
    options: { name: "governmentFormations_hosNppId" },
  },
  {
    collection: "parliamentaryGovernments",
    key: { pmCharacterId: 1 },
    options: { name: "parliamentaryGovernments_pmCharacterId" },
  },
  {
    collection: "parliamentaryGovernments",
    key: { countryId: 1, cycle: 1, status: 1 },
    options: { name: "parliamentaryGovernments_countryId_cycle_status" },
  },
  // Impeachment sweeps identify active stages, and filing checks the target's latest case.
  {
    collection: "impeachments",
    key: { stage: 1, countryId: 1, targetOffice: 1, state: 1 },
    options: { name: "impeachments_stage_countryId_targetOffice_state" },
  },
  {
    collection: "impeachments",
    key: { countryId: 1, createdAt: -1 },
    options: { name: "impeachments_countryId_createdAt" },
  },
  {
    collection: "impeachments",
    key: { countryId: 1, targetCharacterId: 1, turnFiled: -1 },
    options: { name: "impeachments_countryId_targetCharacterId_turnFiled" },
  },
  {
    collection: "impeachments",
    key: { countryId: 1, targetNppId: 1, turnFiled: -1 },
    options: { name: "impeachments_countryId_targetNppId_turnFiled" },
  },
  {
    collection: "rulingPartyPurgeEvents",
    key: { countryId: 1, processed: 1 },
    options: { name: "rulingPartyPurgeEvents_countryId_processed" },
  },
  // Court rosters order seats by number; player surfaces look up the seated justice.
  {
    collection: "supremeCourtSeats",
    key: { countryId: 1, seatNumber: 1 },
    options: { name: "supremeCourtSeats_countryId_seatNumber" },
  },
  {
    collection: "supremeCourtSeats",
    key: { justiceCharacterId: 1 },
    options: { name: "supremeCourtSeats_justiceCharacterId" },
  },
  {
    collection: "ukJudicialReviewCases",
    key: { countryId: 1 },
    options: { name: "ukJudicialReviewCases_countryId" },
  },
  {
    collection: "constitutionalChallenges",
    key: { countryId: 1, status: 1, filedAtTurn: -1 },
    options: { name: "constitutionalChallenges_countryId_status_filedAtTurn" },
  },
  {
    collection: "constitutionalChallenges",
    key: { countryId: 1, filedAtTurn: -1, createdAt: -1 },
    options: { name: "constitutionalChallenges_countryId_filedAtTurn_createdAt" },
  },
  {
    collection: "constitutionalChallenges",
    key: { countryId: 1, targetType: 1, targetId: 1 },
    options: {
      name: "constitutionalChallenges_target_pending_unique",
      unique: true,
      partialFilterExpression: { status: "pending" },
    },
  },
  {
    collection: "japanSupremeCourt",
    key: { kind: 1, status: 1, closesTurn: 1 },
    options: { name: "japanSupremeCourt_openDocket" },
  },
];

export async function seedGovernmentLifecycleRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of GOVERNMENT_LIFECYCLE_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
