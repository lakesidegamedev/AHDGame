import {
  FEDERAL_SUPPLY_PARTY_NPP_INDEX,
  NATIONAL_PARTY_NPP_INDEX,
} from "@/lib/legislature/nationalPartyNppIndex";
import { STATE_BILL_PARTY_NPP_INDEX } from "@/lib/legislature/stateBillPartyNppIndex";
import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";
import { seedConflictAndDefenceRecordsIndexes } from "./conflictAndDefenceRecords";
import { seedElectionTransitionRecordsIndexes } from "./electionTransitionRecords";
import { seedEventRecordsIndexes } from "./eventRecords";
import { seedFederationRecordsIndexes } from "./federationRecords";
import { seedGovernmentLifecycleRecordsIndexes } from "./governmentLifecycleRecords";
import { seedGovernmentRecordsIndexes } from "./governmentRecords";
import { seedLegacyCollectionIndexes } from "./legacyCollections";
import { seedLegacyCollectionBatchTwoIndexes } from "./legacyCollectionsBatchTwo";
import { seedMarketAndTreasuryRecordsIndexes } from "./marketAndTreasuryRecords";
import { seedPartyAndDiplomacyRecordsIndexes } from "./partyAndDiplomacyRecords";
import { seedRegionalRecordsIndexes } from "./regionalRecords";
import { seedResetFinanceRecordsIndexes } from "./resetFinanceRecords";
import { seedUnionRecordsIndexes } from "./unionRecords";

const HOT_LEGACY_INDEX_SPECS: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Use the same name and options as the achievement seeder.
  { collection: "achievements", key: { slug: 1 }, options: { name: "slug_1", unique: true } },
  { collection: "achievements", key: { order: 1 }, options: { name: "achievements_order" } },
  {
    collection: "centralBanks",
    key: { countryId: 1 },
    options: { name: "centralBanks_countryId" },
  },
  {
    collection: "centralBanks",
    key: { chairCharacterId: 1 },
    options: { name: "centralBanks_chairCharacterId" },
  },
  {
    collection: "centralBanks",
    key: { "fomcBoard.characterId": 1 },
    options: { name: "centralBanks_fomcBoard_characterId" },
  },
  {
    collection: "confidenceVotes",
    key: { countryId: 1, openedAt: -1 },
    options: { name: "confidenceVotes_country_openedAt" },
  },
  {
    collection: "fomcNominations",
    key: { countryId: 1, status: 1, proposedAt: 1 },
    options: { name: "fomcNominations_country_status_proposedAt" },
  },
  {
    collection: "fomcNominations",
    key: { bankId: 1, status: 1, seatId: 1 },
    options: { name: "fomcNominations_bank_status_seat" },
  },
  {
    collection: "fomcNominations",
    key: { status: 1, votingEndsOnTurn: 1 },
    options: { name: "fomcNominations_status_votingEndsOnTurn" },
  },
  {
    collection: "gameConfig",
    key: { commandEconomyEnabled: 1 },
    options: { name: "gameConfig_commandEconomyEnabled", sparse: true },
  },
  {
    collection: "houseLeadershipElections",
    key: { status: 1 },
    options: { name: "houseLeadershipElections_status" },
  },
  {
    collection: "houseLeadershipNominations",
    key: { role: 1, status: 1, updatedAt: 1 },
    options: { name: "houseLeadershipNominations_role_status_updatedAt" },
  },
  {
    collection: "houseLeadershipNominations",
    key: { nomineeId: 1, status: 1 },
    options: { name: "houseLeadershipNominations_nominee_status" },
  },
  {
    collection: "legislationTypes",
    key: { countryScope: 1, policyDomain: 1, subCategory: 1 },
    options: { name: "legislationTypes_countryScope_domain_subCategory" },
  },
  {
    collection: "noConfidenceVotes",
    key: { countryId: 1, turnProposed: -1 },
    options: { name: "noConfidenceVotes_country_turnProposed" },
  },
  {
    collection: "noConfidenceVotes",
    key: { status: 1, countryId: 1, closedAt: 1 },
    options: { name: "noConfidenceVotes_status_country_closedAt" },
  },
  {
    collection: "noConfidenceVotes",
    key: { openedAt: -1 },
    options: { name: "noConfidenceVotes_openedAt" },
  },
  {
    collection: "partyBudget",
    key: { countryId: 1, partyId: 1, scope: 1, stateId: 1 },
    options: { name: "partyBudget_country_party_scope_state" },
  },
  {
    collection: "partyBudget",
    key: { countryId: 1, scope: 1, stateId: 1 },
    options: { name: "partyBudget_country_scope_state" },
  },
  {
    collection: "referendums",
    key: { countryId: 1, status: 1, requestedTurn: 1 },
    options: { name: "referendums_country_status_requestedTurn" },
  },
  {
    collection: "referendums",
    key: { regionId: 1, status: 1, updatedAt: -1 },
    options: { name: "referendums_region_status_updatedAt" },
  },
  {
    collection: "referendums",
    key: { status: 1, updatedAt: -1 },
    options: { name: "referendums_status_updatedAt" },
  },
  { collection: "referendums", key: { updatedAt: -1 }, options: { name: "referendums_updatedAt" } },
  {
    collection: "scotusNominations",
    key: { countryId: 1, status: 1, proposedAt: -1 },
    options: { name: "scotusNominations_country_status_proposedAt" },
  },
  {
    collection: "scotusNominations",
    key: { countryId: 1, seatNumber: 1, votingEndsOnTurn: 1 },
    options: { name: "scotusNominations_country_seat_votingEndsOnTurn" },
  },
  {
    collection: "scotusNominations",
    key: { status: 1, votingEndsOnTurn: 1, votingEndsAt: 1 },
    options: { name: "scotusNominations_status_votingEndsOnTurn_votingEndsAt" },
  },
  {
    collection: "seats",
    key: { countryId: 1, electionType: 1 },
    options: { name: "seats_country_electionType" },
  },
  {
    collection: "seats",
    key: { countryId: 1, officeType: 1 },
    options: { name: "seats_country_officeType" },
  },
  {
    collection: "senateLeadershipElections",
    key: { status: 1 },
    options: { name: "senateLeadershipElections_status" },
  },
  {
    collection: "senateLeadershipNominations",
    key: { role: 1, status: 1, updatedAt: 1 },
    options: { name: "senateLeadershipNominations_role_status_updatedAt" },
  },
  {
    collection: "senateLeadershipNominations",
    key: { nomineeId: 1, status: 1 },
    options: { name: "senateLeadershipNominations_nominee_status" },
  },
  {
    collection: "speakerNominations",
    key: { status: 1, votesFor: -1, createdAt: 1 },
    options: { name: "speakerNominations_status_votesFor_createdAt" },
  },
  {
    collection: "speakerNominations",
    key: { nomineeId: 1, status: 1 },
    options: { name: "speakerNominations_nominee_status" },
  },
  {
    collection: "statePolicies",
    key: { stateId: 1, legislationTypeId: 1 },
    options: { name: "statePolicies_state_legislationType" },
  },
  {
    collection: "statePolicies",
    key: { legislationTypeId: 1, scope: 1 },
    options: { name: "statePolicies_legislationType_scope" },
  },
  {
    collection: "stateResourceCapacity",
    key: { stateId: 1, countryId: 1 },
    options: { name: "stateResourceCapacity_state_country" },
  },
  {
    collection: "stateResourceCapacity",
    key: { countryId: 1, stateId: 1 },
    options: { name: "stateResourceCapacity_country_state" },
  },
  {
    collection: "stateSectorSpecializations",
    key: { countryId: 1 },
    options: { name: "stateSectorSpecializations_countryId" },
  },
  {
    collection: "tariffs",
    key: { countryId: 1, scopeType: 1, createdAt: 1 },
    options: { name: "tariffs_country_scope_createdAt" },
  },
  {
    collection: "tariffs",
    key: { countryId: 1, updatedAt: -1, createdAt: -1 },
    options: { name: "tariffs_country_updatedAt_createdAt" },
  },
  { collection: "tariffs", key: { sourceBillId: 1 }, options: { name: "tariffs_sourceBillId" } },
  { collection: "ukBudgets", key: { fiscalYear: 1 }, options: { name: "ukBudgets_fiscalYear" } },
  // Include rival unions while keeping the seeded-union unique index independent.
  {
    collection: "unions",
    key: { countryId: 1, sectorType: 1, _id: 1 },
    options: { name: "unions_country_sector_id" },
  },
  { collection: "unions", key: { ownerId: 1 }, options: { name: "unions_ownerId" } },
  // State, sectors, and overview hot-path indexes.
  {
    collection: "corporateSectors",
    key: { countryId: 1, sectorType: 1 },
    options: { name: "corporateSectors_country_sectorType" },
  },
  {
    collection: "corporateSectors",
    key: { sectorType: 1 },
    options: { name: "corporateSectors_sectorType" },
  },
  {
    collection: "corporateSectors",
    key: { forSale: 1 },
    options: {
      name: "corporateSectors_forSale_partial",
      partialFilterExpression: { forSale: { $type: "object" } },
    },
  },
  {
    collection: "corporateSectors",
    key: { stateId: 1, sectorType: 1 },
    options: {
      name: "corporateSectors_state_sectorType_queued",
      partialFilterExpression: { "buildQueue.0": { $exists: true } },
    },
  },
  {
    collection: "corporateSectors",
    key: { representingUnionId: 1 },
    options: {
      name: "corporateSectors_representingUnionId_null_partial",
      partialFilterExpression: { representingUnionId: null },
    },
  },
  {
    collection: "corporations",
    key: { "shareholders.corporationId": 1 },
    options: { name: "corporations_shareholders_corporationId", sparse: true },
  },
  {
    collection: "corporations",
    key: { countryId: 1, createdAt: -1 },
    options: { name: "corporations_country_createdAt" },
  },
  {
    collection: "electedOfficials",
    key: { countryId: 1, officeType: 1, state: 1 },
    options: { name: "electedOfficials_country_officeType_state" },
  },
  {
    collection: "electedOfficials",
    key: { state: 1, countryId: 1, officeType: 1 },
    options: { name: "electedOfficials_state_country_officeType" },
  },
  {
    collection: "elections",
    key: { countryId: 1, status: 1, state: 1, electionType: 1 },
    options: { name: "elections_country_status_state_type" },
  },
  {
    collection: "elections",
    key: { status: 1, endTime: 1 },
    options: { name: "elections_status_endTime" },
  },
  {
    collection: "elections",
    key: { status: 1, startTime: 1 },
    options: { name: "elections_status_startTime" },
  },
  {
    collection: "stateBills",
    key: { stateId: 1, status: 1 },
    options: { name: "stateBills_stateId_status" },
  },
  {
    collection: "crises",
    key: { status: 1, regionIds: 1 },
    options: { name: "crises_status_regionIds" },
  },
  {
    collection: "crises",
    key: { status: 1, startTurn: 1 },
    options: { name: "crises_status_startTurn" },
  },
  {
    collection: "corporationPrivatizationVotes",
    key: { corporationId: 1, status: 1 },
    options: { name: "corporationPrivatizationVotes_corp_status" },
  },
];

// Compound indexes on hot read paths: bills list, notifications, election lookups,
// primary snapshots, politician sorts, and the unread-mail counter hit on every auth/me.
export async function seedPerfIndexes(db: Db, log: (msg: string) => void) {
  log("Performance indexes:");
  await ensureIndex(
    db,
    "bills",
    NATIONAL_PARTY_NPP_INDEX.key,
    NATIONAL_PARTY_NPP_INDEX.options,
    log
  );
  await ensureIndex(
    db,
    "bills",
    FEDERAL_SUPPLY_PARTY_NPP_INDEX.key,
    FEDERAL_SUPPLY_PARTY_NPP_INDEX.options,
    log
  );
  await ensureIndex(
    db,
    "stateBills",
    STATE_BILL_PARTY_NPP_INDEX.key,
    STATE_BILL_PARTY_NPP_INDEX.options,
    log
  );
  await ensureIndex(
    db,
    "checkpointRuns",
    { startedAt: 1 },
    { name: "checkpointRuns_startedAt", expireAfterSeconds: 7 * 86400 },
    log
  );

  // Native Grand Assembly replacement journals are queried once per chamber.
  await ensureIndex(
    db,
    "bg1991ListReplacements",
    { parentReceiptId: 1, generation: 1, _id: 1 },
    { name: "bg1991ListReplacements_parent_generation" },
    log
  );
  await ensureIndex(
    db,
    "bgGrandConstituencyByElections",
    { status: 1, parentReceiptId: 1 },
    { name: "bgGrandConstituencyByElections_active_parent" },
    log
  );
  await ensureIndex(
    db,
    "bgGrandConstituencyByElections",
    { parentReceiptId: 1, status: 1, districtId: 1, completedAtTurn: -1, generation: -1 },
    { name: "bgGrandConstituencyByElections_previous_holder" },
    log
  );

  // Clock repair filters successful logs within the current reset iteration.
  await ensureIndex(
    db,
    "turnLogs",
    {
      success: 1,
      "iteration.type": 1,
      "iteration.number": 1,
      turn: -1,
      gameTime: -1,
    },
    { name: "turnLogs_success_iteration_clock" },
    log
  );
  // Legacy worlds without an iteration still need an ordered successful scan.
  await ensureIndex(
    db,
    "turnLogs",
    {
      success: 1,
      turn: -1,
      gameTime: -1,
    },
    { name: "turnLogs_success_clock" },
    log
  );

  // Aggregate/background countries refresh one deterministic sixth of the
  // roster per turn. This keeps the hot read proportional to the due bucket.
  await ensureIndex(
    db,
    "macroCountries",
    { tickBucket: 1 },
    { name: "macroCountries_tickBucket" },
    log
  );
  await ensureIndex(
    db,
    "macroCountries",
    { presetId: 1, simulationTier: 1 },
    { name: "macroCountries_presetId_simulationTier" },
    log
  );

  await ensureIndex(
    db,
    "bills",
    { "lifecycleReceipts.turn": 1, countryId: 1, originChamber: 1 },
    { name: "bills_lifecycle_receipts_turn" },
    log
  );

  // bills: list filters + sort
  await ensureIndex(
    db,
    "bills",
    { countryId: 1, status: 1, proposedAt: -1 },
    { name: "bills_countryId_status_proposedAt" },
    log
  );
  await ensureIndex(
    db,
    "bills",
    { countryId: 1, currentChamber: 1, status: 1, proposedAt: -1 },
    { name: "bills_countryId_chamber_status_proposedAt" },
    log
  );
  await ensureIndex(db, "bills", { proposedAt: -1 }, { name: "bills_proposedAt" }, log);

  // stateBills: per-turn atomic lifecycle claims. Each query prefers the
  // game-clock deadline and falls back to the wall-clock field for legacy rows.
  await ensureIndex(
    db,
    "stateBills",
    { status: 1, votingEndsOnTurn: 1, votingEndsAt: 1 },
    { name: "stateBills_status_votingDeadline" },
    log
  );
  await ensureIndex(
    db,
    "stateBills",
    { status: 1, governorActionDeadlineOnTurn: 1, governorActionDeadline: 1 },
    { name: "stateBills_status_governorDeadline" },
    log
  );
  await ensureIndex(
    db,
    "stateBills",
    { status: 1, overrideVotingEndsOnTurn: 1, overrideVotingEndsAt: 1 },
    { name: "stateBills_status_overrideDeadline" },
    log
  );

  // notifications: per-user list + unread counter
  await ensureIndex(
    db,
    "notifications",
    { userId: 1, createdAt: -1 },
    { name: "notifications_userId_createdAt" },
    log
  );
  await ensureIndex(
    db,
    "notifications",
    { userId: 1, read: 1 },
    { name: "notifications_userId_read" },
    log
  );

  // elections: batch lookups by electionId
  await ensureIndex(
    db,
    "electionCandidates",
    { electionId: 1 },
    { name: "electionCandidates_electionId" },
    log
  );
  // electionCandidates: a character's own candidacies (supportEvents.ts's
  // applySupportDelta). Found missing while auditing scalability toward a
  // 30-50-country sim; every call was a full collection scan.
  await ensureIndex(
    db,
    "electionCandidates",
    { characterId: 1 },
    { sparse: true, name: "electionCandidates_characterId" },
    log
  );
  await ensureIndex(
    db,
    "electionVoteTallies",
    { electionId: 1 },
    { name: "electionVoteTallies_electionId" },
    log
  );
  // Runtime reset drops electionResultSnapshots, including its indexes, while
  // migration markers intentionally survive. Bootstrap must therefore restore
  // both indexes; the one-off migration alone cannot protect the new world.
  await ensureIndex(
    db,
    "electionResultSnapshots",
    { electionId: 1 },
    { unique: true, name: "election_result_snapshot_election" },
    log
  );
  await ensureIndex(
    db,
    "electionResultSnapshots",
    { countryId: 1, electionType: 1, cycle: -1 },
    { name: "election_result_snapshot_history" },
    log
  );

  // electedOfficials: lookup a character's offices
  await ensureIndex(
    db,
    "electedOfficials",
    { characterId: 1, officeType: 1 },
    { name: "electedOfficials_characterId_officeType" },
    log
  );

  // electedOfficials: the NPP half of the same lookup. The seat-loss sweep
  // asks "does this leadership holder still sit in the chamber" as one $or over
  // characterId and nppId, and an $or is only served by an index when EVERY
  // branch has one: otherwise the whole query falls back to a collection scan.
  // That sweep runs each turn and on both congress leadership page loads.
  await ensureIndex(
    db,
    "electedOfficials",
    { nppId: 1, officeType: 1 },
    { name: "electedOfficials_nppId_officeType" },
    log
  );

  // electedOfficials: party presence by region, for the party growth frontier.
  // `getPartyPresenceStates` asks "which regions hold an office for this party"
  // on every party hub load, every recruitment/relocation picker, and every
  // join or recruit attempt. Without this the collection has no `party` index at
  // all and each of those is a full scan.
  await ensureIndex(
    db,
    "electedOfficials",
    { party: 1, state: 1 },
    { name: "electedOfficials_party_state" },
    log
  );

  // nppEndorsements: endorsements per election
  await ensureIndex(
    db,
    "nppEndorsements",
    { electionId: 1, isActive: 1 },
    { name: "nppEndorsements_electionId_isActive" },
    log
  );

  // primarySnapshots: desc for latest/aggregation, asc for chronological history charts
  await ensureIndex(
    db,
    "primarySnapshots",
    { electionId: 1, recordedAt: -1 },
    { name: "primarySnapshots_electionId_recordedAt_desc" },
    log
  );
  await ensureIndex(
    db,
    "primarySnapshots",
    { electionId: 1, recordedAt: 1 },
    { name: "primarySnapshots_electionId_recordedAt_asc" },
    log
  );

  // Federal budget history is filtered by country and returned by newest turn.
  // The former collection scan examined all 577 local rows and performed a
  // blocking sort; this compound supports both the country filter and ordering.
  await ensureIndex(
    db,
    "federalBudgetSnapshots",
    { countryId: 1, turn: -1 },
    { name: "federalBudgetSnapshots_country_turn" },
    log
  );

  // npps: active NPP filter
  await ensureIndex(
    db,
    "npps",
    { retiredAt: 1, countryId: 1 },
    { name: "npps_retiredAt_countryId" },
    log
  );
  // npps: the main NPP action-processing loop's hot per-cycle query
  // (nppActionProcessing.ts: retiredAt:null + actionPoints:{$gte:1}).
  // retiredAt alone is low-selectivity (most NPPs are non-retired at any
  // point), so this compound was needed for the query to actually narrow
  // down instead of scanning most of the collection: found while auditing
  // scalability toward a 30-50-country sim (40-80K+ NPPs).
  await ensureIndex(
    db,
    "npps",
    { retiredAt: 1, actionPoints: 1 },
    { name: "npps_retiredAt_actionPoints" },
    log
  );

  // characters: politicians list sort
  await ensureIndex(
    db,
    "characters",
    { countryId: 1, politicalInfluence: -1 },
    { name: "characters_countryId_politicalInfluence" },
    log
  );
  // characters: party roster filtering (politician list, party member pages)
  await ensureIndex(
    db,
    "characters",
    { party: 1, countryId: 1 },
    { name: "characters_party_countryId" },
    log
  );
  // characters: office lookup for officials pages (sparse because most are null)
  await ensureIndex(
    db,
    "characters",
    { currentOffice: 1 },
    { name: "characters_currentOffice", sparse: true },
    log
  );

  // npps: party roster filtering
  await ensureIndex(db, "npps", { party: 1, countryId: 1 }, { name: "npps_party_countryId" }, log);
  // npps: state-based filtering (regional council, landtag lookups)
  await ensureIndex(
    db,
    "npps",
    { homeState: 1, countryId: 1 },
    { name: "npps_homeState_countryId" },
    log
  );

  // playerMail: unread mail count (hit on every auth/me)
  await ensureIndex(
    db,
    "playerMail",
    { toUserId: 1, read: 1, deletedByRecipient: 1 },
    { name: "playerMail_toUserId_read_deleted" },
    log
  );

  // playerContentReports: moderator queue by status, and the one-open-report
  // check per reporter and target
  await ensureIndex(
    db,
    "playerContentReports",
    { status: 1, createdAt: -1 },
    { name: "playerContentReports_status_createdAt" },
    log
  );
  await ensureIndex(
    db,
    "playerContentReports",
    { reportedByUserId: 1, targetUserId: 1, status: 1 },
    { name: "playerContentReports_reporter_target_status" },
    log
  );

  // politicalParties: leadership lookups (chair, viceChair, treasurer)
  await ensureIndex(
    db,
    "politicalParties",
    { chairId: 1 },
    { name: "politicalParties_chairId", sparse: true },
    log
  );
  await ensureIndex(
    db,
    "politicalParties",
    { viceChairId: 1 },
    { name: "politicalParties_viceChairId", sparse: true },
    log
  );
  await ensureIndex(
    db,
    "politicalParties",
    { treasurerId: 1 },
    { name: "politicalParties_treasurerId", sparse: true },
    log
  );

  // campaigns: candidate-side lookup hit by the InteractCard's media-sustain
  // detection on every GET /api/characters/[id]/influence when target is at
  // fav=100. Without this, the query degrades to a collection scan as the
  // historical campaigns archive grows.
  await ensureIndex(db, "campaigns", { candidateId: 1 }, { name: "campaigns_candidateId" }, log);
  // electionCandidates: NPP lookups (admin delete, NPP profile queries)
  await ensureIndex(
    db,
    "electionCandidates",
    { nppId: 1 },
    { name: "electionCandidates_nppId", sparse: true },
    log
  );

  // campaigns: election-scoped lookups (election page, resolution)
  await ensureIndex(db, "campaigns", { electionId: 1 }, { name: "campaigns_electionId" }, log);

  // corporationHistory, commodityPriceHistory, actionLogs and
  // statePartyElections are deliberately NOT indexed here. seedSlowQueryIndexes
  // has owned those four; they were duplicated into this
  // module with byte-identical collection, key spec, name and
  // options, so each copy bought nothing and cost a no-op round trip per seed.

  // bonds: bondTurn.ts scans active bonds via `find({matured:false})` multiple
  // times per turn (Phase 1 and Phase 7 snapshots, plus stockExchangeSnapshot).
  // Existing compound indexes on (issuerType, countryId, matured) and
  // (holders.characterId, matured, defaulted) cover specific filter shapes,
  // but a leading-matured index supports the bare {matured:false} scan that
  // dominates the turn loop. Currently 608 docs / 86 active in production
  // adding ahead of growth, not as a hotfix.
  await ensureIndex(db, "bonds", { matured: 1, _id: 1 }, { name: "bonds_matured_id" }, log);
  // Creditor-side lookups: `{"holders.corporationId": id, matured: false}`. The
  // corp detail page and the dissolve preview have always run it;
  // adds the bond-issuance route, which needs a corp's portfolio to price its
  // exit equity. The sibling (holders.characterId, matured, defaulted) index
  // covers the character case but nothing covered the corporate one.
  await ensureIndex(
    db,
    "bonds",
    { "holders.corporationId": 1, matured: 1 },
    { name: "bonds_holderCorp_matured" },
    log
  );

  // Route hot paths: parties, national metrics, stock market, news, and sector detail.
  await ensureIndex(
    db,
    "politicalParties",
    { countryId: 1, isDefunct: 1, isDefault: -1, name: 1 },
    { name: "politicalParties_country_active_sort" },
    log
  );
  await ensureIndex(
    db,
    "characters",
    { countryId: 1, party: 1, userId: 1 },
    { name: "characters_country_party_user" },
    log
  );
  await ensureIndex(db, "users", { isBanned: 1 }, { name: "users_isBanned" }, log);
  await ensureIndex(db, "users", { lastLogin: -1 }, { name: "users_lastLogin_desc" }, log);
  await ensureIndex(db, "users", { lastActivity: -1 }, { name: "users_lastActivity_desc" }, log);
  await ensureIndex(
    db,
    "npps",
    { countryId: 1, party: 1, retiredAt: 1 },
    { name: "npps_country_party_retired" },
    log
  );
  await ensureIndex(
    db,
    "statePartyOrg",
    { countryId: 1, partyId: 1, organization: 1 },
    { name: "statePartyOrg_country_party_org" },
    log
  );
  await ensureIndex(
    db,
    "partyHistory",
    { countryId: 1, turn: 1, partyId: 1 },
    { name: "partyHistory_country_turn_party" },
    log
  );
  await ensureIndex(db, "states", { countryId: 1 }, { name: "states_countryId" }, log);
  await ensureIndex(
    db,
    "marketCapHistory",
    { turn: -1 },
    { name: "marketCapHistory_turn_desc" },
    log
  );
  await ensureIndex(
    db,
    "marketCapTicks",
    { exchange: 1, at: 1 },
    { name: "marketCapTicks_exchange_at" },
    log
  );
  await ensureIndex(
    db,
    "marketCapTicks",
    { exchange: 1, turn: 1, at: 1 },
    { name: "marketCapTicks_exchange_turn_at" },
    log
  );
  await ensureIndex(
    db,
    "wealthListHistory",
    { exchange: 1, turn: -1 },
    { name: "wealthListHistory_exchange_turn_desc" },
    log
  );
  await ensureIndex(
    db,
    "newsPosts",
    { parentId: 1, createdAt: -1 },
    { name: "newsPosts_parent_created_desc" },
    log
  );
  await ensureIndex(
    db,
    "newsPosts",
    { authorId: 1, parentId: 1, createdAt: -1 },
    { name: "newsPosts_author_parent_created_desc" },
    log
  );
  await ensureIndex(
    db,
    "newsPosts",
    { isSystem: 1, createdAt: -1 },
    { name: "newsPosts_system_created_desc" },
    log
  );
  await ensureIndex(
    db,
    "newsReactions",
    { userId: 1, postId: 1 },
    { name: "newsReactions_user_post" },
    log
  );
  await ensureIndex(
    db,
    "billDiscussions",
    { billScope: 1, billId: 1, createdAt: -1 },
    { name: "billDiscussions_thread" },
    log
  );
  await ensureIndex(
    db,
    "billDiscussionReactions",
    { discussionId: 1, userId: 1 },
    { name: "billDiscussionReactions_unique", unique: true },
    log
  );
  await ensureIndex(
    db,
    "wireEvents",
    { timestamp: -1 },
    { name: "wireEvents_timestamp_desc" },
    log
  );
  await ensureIndex(
    db,
    "corporateSectors",
    { stateId: 1, sectorType: 1 },
    { name: "corporateSectors_state_sectorType" },
    log
  );
  await ensureIndex(
    db,
    "corporateSectors",
    { corporationId: 1, stateId: 1 },
    { name: "corporateSectors_corporation_state" },
    log
  );

  // ipGeoCache: TTL index auto-removes expired IP lookups (30-day cache)
  await ensureIndex(
    db,
    "ipGeoCache",
    { expiresAt: 1 },
    { name: "ipGeoCache_expiresAt_ttl", expireAfterSeconds: 0 },
    log
  );

  // share + currency order books: every trade scans these collections, which
  // grow with cumulative order volume. Keys derived from the actual query
  // predicates (equality on corp/character/type/status; currency reads add a
  // createdAt sort): see placeShareOrder/fillShareOrder/sellPublicShares and
  // forex exchange/orders routes.
  await ensureIndex(
    db,
    "shareOrders",
    { corporationId: 1, characterId: 1, type: 1, status: 1 },
    { name: "shareOrders_corp_char_type_status" },
    log
  );
  await ensureIndex(
    db,
    "shareOrders",
    { corporationId: 1, type: 1, status: 1 },
    { name: "shareOrders_corp_type_status" },
    log
  );
  // The index-fund quote refresh cancels every open provider quote, then each
  // fund checks its own open bids. Neither predicate has a corporationId, so
  // the order-book indexes above become collection scans as history grows.
  await ensureIndex(
    db,
    "shareOrders",
    { liquidityProvider: 1, status: 1 },
    { name: "shareOrders_liquidityProvider_status" },
    log
  );
  await ensureIndex(
    db,
    "shareOrders",
    { placerFundId: 1, type: 1, status: 1 },
    { name: "shareOrders_placerFund_type_status" },
    log
  );
  // Consolidated "My Orders" view scans every open order for one character
  // across all corporations (no corporationId predicate), so the corp-prefixed
  // indexes above cannot serve it. See getMyOpenShareOrders.
  await ensureIndex(
    db,
    "shareOrders",
    { characterId: 1, status: 1 },
    { name: "shareOrders_char_status" },
    log
  );
  // The index-fund rebalance reads open buy bids by fund before and after
  // cancellation. A reset drops this index, so seed the same name and options
  // to keep coverage in new and reset worlds.
  await ensureIndex(
    db,
    "shareOrders",
    { placerFundId: 1, type: 1, status: 1 },
    { name: "share_orders_fund_open_bids", sparse: true, background: true },
    log
  );
  // Subsidiary-group pages read every open CORPORATE sell order across the
  // world (no corporationId predicate) to reconstruct effective ownership. That
  // is a collection scan over the whole order history without its own index.
  await ensureIndex(
    db,
    "shareOrders",
    { type: 1, status: 1, placerCorporationId: 1 },
    { name: "shareOrders_type_status_placerCorp" },
    log
  );
  await ensureIndex(
    db,
    "shareListings",
    { corporationId: 1, status: 1 },
    { name: "shareListings_corp_status" },
    log
  );
  // Same world-level shape for listings: open corporate listings, no corp filter.
  await ensureIndex(
    db,
    "shareListings",
    { status: 1, sellerCorporationId: 1 },
    { name: "shareListings_status_sellerCorp" },
    log
  );
  await ensureIndex(
    db,
    "currencyOrders",
    { type: 1, createdAt: 1, status: 1 },
    { name: "currencyOrders_type_createdAt_status" },
    log
  );
  await ensureIndex(
    db,
    "currencyOrders",
    { characterId: 1, status: 1, createdAt: -1 },
    { name: "currencyOrders_char_status_createdAt" },
    log
  );

  // orgRegLedger: region-page registration sparkline (getStateRegLedger.ts):
  // find({ countryId, stateId, partyId, metric }).sort({ turn: -1 }).limit(24 × rows/turn).
  // The collection grows every turn (regDriftDecay insertMany + build-org
  // inserts); with only the _id index this was a full collection scan.
  await ensureIndex(
    db,
    "orgRegLedger",
    { countryId: 1, stateId: 1, partyId: 1, metric: 1, turn: -1 },
    { name: "reg_ledger_lookup" },
    log
  );

  // manifestos: every read is on this exact triple: the point lookup behind
  // save/lock (getManifesto) and the `$in` batch behind the elections page
  // (getManifestosForElections). The collection shipped with only the _id
  // index, so all of them were collection scans, and the elections page issues
  // one read per contested Commons race. Not unique: the upsert filter already
  // keys on this triple, and making it unique is a data-integrity decision
  // rather than a performance one.
  await ensureIndex(
    db,
    "manifestos",
    { countryId: 1, electionId: 1, party: 1 },
    { name: "manifestos_country_election_party" },
    log
  );

  for (const { collection, key, options } of HOT_LEGACY_INDEX_SPECS) {
    await ensureIndex(db, collection, key, options, log);
  }

  await seedLegacyCollectionIndexes(db, log);
  await seedLegacyCollectionBatchTwoIndexes(db, log);
  await seedRegionalRecordsIndexes(db, log);
  await seedGovernmentRecordsIndexes(db, log);
  await seedMarketAndTreasuryRecordsIndexes(db, log);
  await seedEventRecordsIndexes(db, log);
  await seedUnionRecordsIndexes(db, log);
  await seedElectionTransitionRecordsIndexes(db, log);
  await seedFederationRecordsIndexes(db, log);
  await seedResetFinanceRecordsIndexes(db, log);
  await seedConflictAndDefenceRecordsIndexes(db, log);
  await seedGovernmentLifecycleRecordsIndexes(db, log);
  await seedPartyAndDiplomacyRecordsIndexes(db, log);
  log("Performance indexes ensured");
}
