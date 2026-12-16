import { expect, it, vi } from "vitest";
import { parliamentSeatsHistoryCollection } from "./parliamentSeatsHistory";
import { parliamentaryGovernmentsCollection } from "./parliamentaryGovernments";
import { partyAgendasCollection } from "./partyAgendas";
import { partyBudgetCollection } from "./partyBudget";
import { partyChartersCollection } from "./partyCharters";
import { partyDiscussionPostsCollection } from "./partyDiscussionPosts";
import { partyGroupFavorabilityCollection } from "./partyGroupFavorability";
import { partyHistoryCollection } from "./partyHistory";
import { partyMembersCollection } from "./partyMembers";
import { partyMembershipEventsCollection } from "./partyMembershipEvents";
import { partyPoliticalStrengthLedgerCollection } from "./partyPoliticalStrengthLedger";
import { partyStrengthPressureCollection } from "./partyStrengthPressure";
import { passwordResetsCollection } from "./passwordResets";
import { patreonReconcileRunsCollection } from "./patreonReconcileRuns";
import { patreonReconcileUnmatchedCollection } from "./patreonReconcileUnmatched";
import { peaceOffersCollection } from "./peaceOffers";
import { pendingNationalizationsCollection } from "./pendingNationalizations";
import { pendingTreasuryTransactionsCollection } from "./pendingTreasuryTransactions";
import { pensionSchemesCollection } from "./pensionSchemes";
import { playerContentReportsCollection } from "./playerContentReports";
import { playerEndorsementLocksCollection } from "./playerEndorsementLocks";
import { playerEndorsementsCollection } from "./playerEndorsements";
import { playerIncomeTaxAssessmentsCollection } from "./playerIncomeTaxAssessments";
import { playerIncomeTaxBatchesCollection } from "./playerIncomeTaxBatches";
import { playerMailCollection } from "./playerMail";
import { playerMailReportsCollection } from "./playerMailReports";
import { pmAppointmentVotesCollection } from "./pmAppointmentVotes";
import { policiesCollection } from "./policies";
import { politicalMetricsCollection } from "./politicalMetrics";
import { politicalMetricsHistoryCollection } from "./politicalMetricsHistory";
import { politicalMetricsRegionHistoryCollection } from "./politicalMetricsRegionHistory";
import { politicalPartiesCollection } from "./politicalParties";
import { politicianOverridesCollection } from "./politicianOverrides";
import { portfolioHistoryCollection } from "./portfolioHistory";
import { primarySnapshotCollection } from "./primarySnapshot";
import { primarySnapshotsCollection } from "./primarySnapshots";
import { primaryStateActionsCollection } from "./primaryStateActions";
import { producerEconomyAccountsCollection } from "./producerEconomyAccounts";
import { producerEconomyTurnChunksCollection } from "./producerEconomyTurnChunks";
import { producerEconomyTurnsCollection } from "./producerEconomyTurns";
import { producerHouseholdSourceCollection } from "./producerHouseholdSource";
import { producerMarketOutcomesCollection } from "./producerMarketOutcomes";
import { producerMarketShadowStateCollection } from "./producerMarketShadowState";
import { producerMarketShadowsCollection } from "./producerMarketShadows";
import { producerOpeningsCollection } from "./producerOpenings";
import { producerPathClaimsCollection } from "./producerPathClaims";
import { producerPublicCarryCollection } from "./producerPublicCarry";
import { productAdvertisingAllocationsCollection } from "./productAdvertisingAllocations";
import { productAdvertisingClearancesCollection } from "./productAdvertisingClearances";
import { productAdvertisingClearingCollection } from "./productAdvertisingClearing";
import { productAdvertisingPayablesCollection } from "./productAdvertisingPayables";
import { productVenturesCollection } from "./productVentures";
import { promoGrantsCollection } from "./promoGrants";
import { prospectingSurveysCollection } from "./prospectingSurveys";
import { rateLimitBucketsCollection } from "./rateLimitBuckets";
import { recruitmentSlatesCollection } from "./recruitmentSlates";
import { redistrictLedgerCollection } from "./redistrictLedger";
import { referendumsCollection } from "./referendums";
import { refugeeReceptionHistoryCollection } from "./refugeeReceptionHistory";
import { regionDemographicsCollection } from "./regionDemographics";
import { regionalBudgetsCollection } from "./regionalBudgets";
import { reservePoolTransferCommandsCollection } from "./reservePoolTransferCommands";
import { resetCabinetActionStatesCollection } from "./resetCabinetActionStates";
import { resetDepartmentAccountsCollection } from "./resetDepartmentAccounts";
import { resetDepartmentContinuityCollection } from "./resetDepartmentContinuity";
import { resetDepartmentOpeningBoardsCollection } from "./resetDepartmentOpeningBoards";
import { resetLawEnactmentReceiptsCollection } from "./resetLawEnactmentReceipts";
import { resetLawOpeningBoardsCollection } from "./resetLawOpeningBoards";
import { resetLawProgramsCollection } from "./resetLawPrograms";
import { resetMetricSnapshotsCollection } from "./resetMetricSnapshots";
import { resetNationalTreasuriesCollection } from "./resetNationalTreasuries";
import { resetRegionalOpeningBoardsCollection } from "./resetRegionalOpeningBoards";
import { retiredCharactersCollection } from "./retiredCharacters";
import { retiredCommodityArchiveCollection } from "./retiredCommodityArchive";
import { ro1992ElectoralProposalsCollection } from "./ro1992ElectoralProposals";
import { roadmapCategoriesCollection } from "./roadmapCategories";
import { roadmapItemsCollection } from "./roadmapItems";
import { rulingPartyPurgeEventsCollection } from "./rulingPartyPurgeEvents";
import { russianAssemblyOfficeArchivesCollection } from "./russianAssemblyOfficeArchives";
import { russianAssemblySeatingsCollection } from "./russianAssemblySeatings";
import { russianConstitutionalProposalsCollection } from "./russianConstitutionalProposals";
import { russianCouncilCompositionSeatingsCollection } from "./russianCouncilCompositionSeatings";
import { russianCouncilElectionOpeningsCollection } from "./russianCouncilElectionOpenings";
import { russianCouncilElectionResultsCollection } from "./russianCouncilElectionResults";
import { russianCouncilFormationProposalsCollection } from "./russianCouncilFormationProposals";
import { russianDumaConvocationsCollection } from "./russianDumaConvocations";
import { russianDumaElectionResultsCollection } from "./russianDumaElectionResults";
import { russianDumaLawProposalsCollection } from "./russianDumaLawProposals";
import { russianDumaRepeatOpeningsCollection } from "./russianDumaRepeatOpenings";
import { russianPresidentialElectionResultsCollection } from "./russianPresidentialElectionResults";
import { russianPresidentialOfficeArchivesCollection } from "./russianPresidentialOfficeArchives";
import { russianRegionalAuthoritiesCollection } from "./russianRegionalAuthorities";
import type { CollectionSource } from "./source";

const adapters: [name: string, open: (source: CollectionSource) => unknown][] = [
  ["parliamentSeatsHistory", parliamentSeatsHistoryCollection],
  ["parliamentaryGovernments", parliamentaryGovernmentsCollection],
  ["partyAgendas", partyAgendasCollection],
  ["partyBudget", partyBudgetCollection],
  ["partyCharters", partyChartersCollection],
  ["partyDiscussionPosts", partyDiscussionPostsCollection],
  ["partyGroupFavorability", partyGroupFavorabilityCollection],
  ["partyHistory", partyHistoryCollection],
  ["partyMembers", partyMembersCollection],
  ["partyMembershipEvents", partyMembershipEventsCollection],
  ["partyPoliticalStrengthLedger", partyPoliticalStrengthLedgerCollection],
  ["partyStrengthPressure", partyStrengthPressureCollection],
  ["passwordResets", passwordResetsCollection],
  ["patreonReconcileRuns", patreonReconcileRunsCollection],
  ["patreonReconcileUnmatched", patreonReconcileUnmatchedCollection],
  ["peaceOffers", peaceOffersCollection],
  ["pendingNationalizations", pendingNationalizationsCollection],
  ["pendingTreasuryTransactions", pendingTreasuryTransactionsCollection],
  ["pensionSchemes", pensionSchemesCollection],
  ["playerContentReports", playerContentReportsCollection],
  ["playerEndorsementLocks", playerEndorsementLocksCollection],
  ["playerEndorsements", playerEndorsementsCollection],
  ["playerIncomeTaxAssessments", playerIncomeTaxAssessmentsCollection],
  ["playerIncomeTaxBatches", playerIncomeTaxBatchesCollection],
  ["playerMail", playerMailCollection],
  ["playerMailReports", playerMailReportsCollection],
  ["pmAppointmentVotes", pmAppointmentVotesCollection],
  ["policies", policiesCollection],
  ["politicalMetrics", politicalMetricsCollection],
  ["politicalMetricsHistory", politicalMetricsHistoryCollection],
  ["politicalMetricsRegionHistory", politicalMetricsRegionHistoryCollection],
  ["politicalParties", politicalPartiesCollection],
  ["politicianOverrides", politicianOverridesCollection],
  ["portfolioHistory", portfolioHistoryCollection],
  ["primarySnapshot", primarySnapshotCollection],
  ["primarySnapshots", primarySnapshotsCollection],
  ["primaryStateActions", primaryStateActionsCollection],
  ["producerEconomyAccounts", producerEconomyAccountsCollection],
  ["producerEconomyTurnChunks", producerEconomyTurnChunksCollection],
  ["producerEconomyTurns", producerEconomyTurnsCollection],
  ["producerHouseholdSource", producerHouseholdSourceCollection],
  ["producerMarketOutcomes", producerMarketOutcomesCollection],
  ["producerMarketShadowState", producerMarketShadowStateCollection],
  ["producerMarketShadows", producerMarketShadowsCollection],
  ["producerOpenings", producerOpeningsCollection],
  ["producerPathClaims", producerPathClaimsCollection],
  ["producerPublicCarry", producerPublicCarryCollection],
  ["productAdvertisingAllocations", productAdvertisingAllocationsCollection],
  ["productAdvertisingClearances", productAdvertisingClearancesCollection],
  ["productAdvertisingClearing", productAdvertisingClearingCollection],
  ["productAdvertisingPayables", productAdvertisingPayablesCollection],
  ["productVentures", productVenturesCollection],
  ["promoGrants", promoGrantsCollection],
  ["prospectingSurveys", prospectingSurveysCollection],
  ["rateLimitBuckets", rateLimitBucketsCollection],
  ["recruitmentSlates", recruitmentSlatesCollection],
  ["redistrictLedger", redistrictLedgerCollection],
  ["referendums", referendumsCollection],
  ["refugeeReceptionHistory", refugeeReceptionHistoryCollection],
  ["regionDemographics", regionDemographicsCollection],
  ["regionalBudgets", regionalBudgetsCollection],
  ["reservePoolTransferCommands", reservePoolTransferCommandsCollection],
  ["resetCabinetActionStates", resetCabinetActionStatesCollection],
  ["resetDepartmentAccounts", resetDepartmentAccountsCollection],
  ["resetDepartmentContinuity", resetDepartmentContinuityCollection],
  ["resetDepartmentOpeningBoards", resetDepartmentOpeningBoardsCollection],
  ["resetLawEnactmentReceipts", resetLawEnactmentReceiptsCollection],
  ["resetLawOpeningBoards", resetLawOpeningBoardsCollection],
  ["resetLawPrograms", resetLawProgramsCollection],
  ["resetMetricSnapshots", resetMetricSnapshotsCollection],
  ["resetNationalTreasuries", resetNationalTreasuriesCollection],
  ["resetRegionalOpeningBoards", resetRegionalOpeningBoardsCollection],
  ["retiredCharacters", retiredCharactersCollection],
  ["retiredCommodityArchive", retiredCommodityArchiveCollection],
  ["ro1992ElectoralProposals", ro1992ElectoralProposalsCollection],
  ["roadmapCategories", roadmapCategoriesCollection],
  ["roadmapItems", roadmapItemsCollection],
  ["rulingPartyPurgeEvents", rulingPartyPurgeEventsCollection],
  ["russianAssemblyOfficeArchives", russianAssemblyOfficeArchivesCollection],
  ["russianAssemblySeatings", russianAssemblySeatingsCollection],
  ["russianConstitutionalProposals", russianConstitutionalProposalsCollection],
  ["russianCouncilCompositionSeatings", russianCouncilCompositionSeatingsCollection],
  ["russianCouncilElectionOpenings", russianCouncilElectionOpeningsCollection],
  ["russianCouncilElectionResults", russianCouncilElectionResultsCollection],
  ["russianCouncilFormationProposals", russianCouncilFormationProposalsCollection],
  ["russianDumaConvocations", russianDumaConvocationsCollection],
  ["russianDumaElectionResults", russianDumaElectionResultsCollection],
  ["russianDumaLawProposals", russianDumaLawProposalsCollection],
  ["russianDumaRepeatOpenings", russianDumaRepeatOpeningsCollection],
  ["russianPresidentialElectionResults", russianPresidentialElectionResultsCollection],
  ["russianPresidentialOfficeArchives", russianPresidentialOfficeArchivesCollection],
  ["russianRegionalAuthorities", russianRegionalAuthoritiesCollection],
];

it.each(adapters)("opens %s on the supplied source", (name, open) => {
  const expectedHandle = { name };
  const collection = vi.fn(() => expectedHandle);
  const source = { collection } as unknown as CollectionSource;
  const handle = open(source);

  expect(collection).toHaveBeenCalledExactlyOnceWith(name);
  expect(handle).toBe(expectedHandle);
});
