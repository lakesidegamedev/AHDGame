import { expect, it, vi } from "vitest";
import { healBackupsCollection } from "./healBackups";
import { healRunsCollection } from "./healRuns";
import { healTokensCollection } from "./healTokens";
import { houseLeadershipElectionsCollection } from "./houseLeadershipElections";
import { houseLeadershipNominationsCollection } from "./houseLeadershipNominations";
import { hu1991AssemblyCountsCollection } from "./hu1991AssemblyCounts";
import { hu1991AssemblyFilingLocksCollection } from "./hu1991AssemblyFilingLocks";
import { hu1991AssemblyOfficeArchivesCollection } from "./hu1991AssemblyOfficeArchives";
import { hu1991ConstituencyByElectionsCollection } from "./hu1991ConstituencyByElections";
import { hu1991ListReplacementsCollection } from "./hu1991ListReplacements";
import { hu1994ElectoralProposalsCollection } from "./hu1994ElectoralProposals";
import { hu2011AssemblyCountsCollection } from "./hu2011AssemblyCounts";
import { hu2011AssemblyOfficeArchivesCollection } from "./hu2011AssemblyOfficeArchives";
import { hu2011ConstituencyByElectionsCollection } from "./hu2011ConstituencyByElections";
import { hu2011ElectoralProposalsCollection } from "./hu2011ElectoralProposals";
import { identityObservationsCollection } from "./identityObservations";
import { impeachmentsCollection } from "./impeachments";
import { imperialCharactersCollection } from "./imperialCharacters";
import { indexFundCommandsCollection } from "./indexFundCommands";
import { indexFundPositionsCollection } from "./indexFundPositions";
import { indexFundRedemptionQueueCollection } from "./indexFundRedemptionQueue";
import { indexFundSnapshotsCollection } from "./indexFundSnapshots";
import { indexFundTransactionsCollection } from "./indexFundTransactions";
import { indexFundsCollection } from "./indexFunds";
import { indexListingPetitionsCollection } from "./indexListingPetitions";
import { influenceHistoryCollection } from "./influenceHistory";
import { infraProjectsCollection } from "./infraProjects";
import { interbankLoansCollection } from "./interbankLoans";
import { investorRankingSnapshotsCollection } from "./investorRankingSnapshots";
import { ipGeoCacheCollection } from "./ipGeoCache";
import { landeslistenCollection } from "./landeslisten";
import { leadershipElectionsCollection } from "./leadershipElections";
import { ledgerEntriesCollection } from "./ledgerEntries";
import { ledgerReconciliationsCollection } from "./ledgerReconciliations";
import { ledgerTurnoverByTurnCollection } from "./ledgerTurnoverByTurn";
import { legislationCollection } from "./legislation";
import { legislationTypesCollection } from "./legislationTypes";
import { livingConflictsCollection } from "./livingConflicts";
import { locLedgerCollection } from "./locLedger";
import { macroCountriesCollection } from "./macroCountries";
import { macroMetricsCollection } from "./macroMetrics";
import { macroMetricsHistoryCollection } from "./macroMetricsHistory";
import { manualOfficeHistoryCollection } from "./manualOfficeHistory";
import { manufacturingProductProjectsV2Collection } from "./manufacturingProductProjectsV2";
import { marketAdjustmentSignalsCollection } from "./marketAdjustmentSignals";
import { marketCapHistoryCollection } from "./marketCapHistory";
import { marketCapTicksCollection } from "./marketCapTicks";
import { marketIndexIntradayCollection } from "./marketIndexIntraday";
import { mediaProductProjectsV1Collection } from "./mediaProductProjectsV1";
import { mergerReviewsCollection } from "./mergerReviews";
import { migrationsCollection } from "./migrations";
import { migrationsRunCollection } from "./migrationsRun";
import { militaryUnitsCollection } from "./militaryUnits";
import { ministerialOrdersCollection } from "./ministerialOrders";
import { modAuditLogCollection } from "./modAuditLog";
import { monetaryOperationCommandsCollection } from "./monetaryOperationCommands";
import { moneySupplySnapshotsCollection } from "./moneySupplySnapshots";
import { nationalArsenalCollection } from "./nationalArsenal";
import { nationalCommitteeCandidatesCollection } from "./nationalCommitteeCandidates";
import { nationalCommitteeElectionsCollection } from "./nationalCommitteeElections";
import { nationalCommitteeVotesCollection } from "./nationalCommitteeVotes";
import { nationalDoctrineCollection } from "./nationalDoctrine";
import { nationalManpowerCollection } from "./nationalManpower";
import { nationalPartyCandidatesCollection } from "./nationalPartyCandidates";
import { nationalPartyElectionsCollection } from "./nationalPartyElections";
import { nationalPartyLeadershipCollection } from "./nationalPartyLeadership";
import { nationalPartyVotesCollection } from "./nationalPartyVotes";
import { nationalizationAuctionsCollection } from "./nationalizationAuctions";
import { nationalizationLedgerCollection } from "./nationalizationLedger";
import { nativePushDevicesCollection } from "./nativePushDevices";
import { newsPostsCollection } from "./newsPosts";
import { newsReactionsCollection } from "./newsReactions";
import { ngChamberLeadershipElectionsCollection } from "./ngChamberLeadershipElections";
import { ngChamberLeadershipNominationsCollection } from "./ngChamberLeadershipNominations";
import { noConfidenceVotesCollection } from "./noConfidenceVotes";
import { nonAtomicMoneyFlowReceiptsCollection } from "./nonAtomicMoneyFlowReceipts";
import { notificationsCollection } from "./notifications";
import { npcscChairElectionsCollection } from "./npcscChairElections";
import { npcscChairNominationsCollection } from "./npcscChairNominations";
import { nppEndorsementsCollection } from "./nppEndorsements";
import { nppForeignPolicyDecisionsCollection } from "./nppForeignPolicyDecisions";
import { nppInfluenceAttemptsCollection } from "./nppInfluenceAttempts";
import { nppMarketEntryFunnelsCollection } from "./nppMarketEntryFunnels";
import { nppOperatorDiagnosticsCollection } from "./nppOperatorDiagnostics";
import { nppRelationshipsCollection } from "./nppRelationships";
import { nppVotePredictionsCollection } from "./nppVotePredictions";
import { nppsCollection } from "./npps";
import { nuclearProgramsCollection } from "./nuclearPrograms";
import { offTypeHandoversCollection } from "./offTypeHandovers";
import { officeHistoryArchiveCollection } from "./officeHistoryArchive";
import { orgHeadAgendaActionsCollection } from "./orgHeadAgendaActions";
import { orgRegLedgerCollection } from "./orgRegLedger";
import { organizationFundsCollection } from "./organizationFunds";
import { organizationLeadershipCollection } from "./organizationLeadership";
import { organizationLeadershipElectionsCollection } from "./organizationLeadershipElections";
import { organizationLegislationCollection } from "./organizationLegislation";
import { organizationMembershipProposalsCollection } from "./organizationMembershipProposals";
import { organizationMembershipsCollection } from "./organizationMemberships";
import type { CollectionSource } from "./source";

const adapters: [name: string, open: (source: CollectionSource) => unknown][] = [
  ["healBackups", healBackupsCollection],
  ["healRuns", healRunsCollection],
  ["healTokens", healTokensCollection],
  ["houseLeadershipElections", houseLeadershipElectionsCollection],
  ["houseLeadershipNominations", houseLeadershipNominationsCollection],
  ["hu1991AssemblyCounts", hu1991AssemblyCountsCollection],
  ["hu1991AssemblyFilingLocks", hu1991AssemblyFilingLocksCollection],
  ["hu1991AssemblyOfficeArchives", hu1991AssemblyOfficeArchivesCollection],
  ["hu1991ConstituencyByElections", hu1991ConstituencyByElectionsCollection],
  ["hu1991ListReplacements", hu1991ListReplacementsCollection],
  ["hu1994ElectoralProposals", hu1994ElectoralProposalsCollection],
  ["hu2011AssemblyCounts", hu2011AssemblyCountsCollection],
  ["hu2011AssemblyOfficeArchives", hu2011AssemblyOfficeArchivesCollection],
  ["hu2011ConstituencyByElections", hu2011ConstituencyByElectionsCollection],
  ["hu2011ElectoralProposals", hu2011ElectoralProposalsCollection],
  ["identityObservations", identityObservationsCollection],
  ["impeachments", impeachmentsCollection],
  ["imperialCharacters", imperialCharactersCollection],
  ["indexFundCommands", indexFundCommandsCollection],
  ["indexFundPositions", indexFundPositionsCollection],
  ["indexFundRedemptionQueue", indexFundRedemptionQueueCollection],
  ["indexFundSnapshots", indexFundSnapshotsCollection],
  ["indexFundTransactions", indexFundTransactionsCollection],
  ["indexFunds", indexFundsCollection],
  ["indexListingPetitions", indexListingPetitionsCollection],
  ["influenceHistory", influenceHistoryCollection],
  ["infraProjects", infraProjectsCollection],
  ["interbankLoans", interbankLoansCollection],
  ["investorRankingSnapshots", investorRankingSnapshotsCollection],
  ["ipGeoCache", ipGeoCacheCollection],
  ["landeslisten", landeslistenCollection],
  ["leadershipElections", leadershipElectionsCollection],
  ["ledgerEntries", ledgerEntriesCollection],
  ["ledgerReconciliations", ledgerReconciliationsCollection],
  ["ledgerTurnoverByTurn", ledgerTurnoverByTurnCollection],
  ["legislation", legislationCollection],
  ["legislationTypes", legislationTypesCollection],
  ["livingConflicts", livingConflictsCollection],
  ["locLedger", locLedgerCollection],
  ["macroCountries", macroCountriesCollection],
  ["macroMetrics", macroMetricsCollection],
  ["macroMetricsHistory", macroMetricsHistoryCollection],
  ["manualOfficeHistory", manualOfficeHistoryCollection],
  ["manufacturingProductProjectsV2", manufacturingProductProjectsV2Collection],
  ["marketAdjustmentSignals", marketAdjustmentSignalsCollection],
  ["marketCapHistory", marketCapHistoryCollection],
  ["marketCapTicks", marketCapTicksCollection],
  ["marketIndexIntraday", marketIndexIntradayCollection],
  ["mediaProductProjectsV1", mediaProductProjectsV1Collection],
  ["mergerReviews", mergerReviewsCollection],
  ["migrations", migrationsCollection],
  ["migrationsRun", migrationsRunCollection],
  ["militaryUnits", militaryUnitsCollection],
  ["ministerialOrders", ministerialOrdersCollection],
  ["modAuditLog", modAuditLogCollection],
  ["monetaryOperationCommands", monetaryOperationCommandsCollection],
  ["moneySupplySnapshots", moneySupplySnapshotsCollection],
  ["nationalArsenal", nationalArsenalCollection],
  ["nationalCommitteeCandidates", nationalCommitteeCandidatesCollection],
  ["nationalCommitteeElections", nationalCommitteeElectionsCollection],
  ["nationalCommitteeVotes", nationalCommitteeVotesCollection],
  ["nationalDoctrine", nationalDoctrineCollection],
  ["nationalManpower", nationalManpowerCollection],
  ["nationalPartyCandidates", nationalPartyCandidatesCollection],
  ["nationalPartyElections", nationalPartyElectionsCollection],
  ["nationalPartyLeadership", nationalPartyLeadershipCollection],
  ["nationalPartyVotes", nationalPartyVotesCollection],
  ["nationalizationAuctions", nationalizationAuctionsCollection],
  ["nationalizationLedger", nationalizationLedgerCollection],
  ["nativePushDevices", nativePushDevicesCollection],
  ["newsPosts", newsPostsCollection],
  ["newsReactions", newsReactionsCollection],
  ["ngChamberLeadershipElections", ngChamberLeadershipElectionsCollection],
  ["ngChamberLeadershipNominations", ngChamberLeadershipNominationsCollection],
  ["noConfidenceVotes", noConfidenceVotesCollection],
  ["nonAtomicMoneyFlowReceipts", nonAtomicMoneyFlowReceiptsCollection],
  ["notifications", notificationsCollection],
  ["npcscChairElections", npcscChairElectionsCollection],
  ["npcscChairNominations", npcscChairNominationsCollection],
  ["nppEndorsements", nppEndorsementsCollection],
  ["nppForeignPolicyDecisions", nppForeignPolicyDecisionsCollection],
  ["nppInfluenceAttempts", nppInfluenceAttemptsCollection],
  ["nppMarketEntryFunnels", nppMarketEntryFunnelsCollection],
  ["nppOperatorDiagnostics", nppOperatorDiagnosticsCollection],
  ["nppRelationships", nppRelationshipsCollection],
  ["nppVotePredictions", nppVotePredictionsCollection],
  ["npps", nppsCollection],
  ["nuclearPrograms", nuclearProgramsCollection],
  ["offTypeHandovers", offTypeHandoversCollection],
  ["officeHistoryArchive", officeHistoryArchiveCollection],
  ["orgHeadAgendaActions", orgHeadAgendaActionsCollection],
  ["orgRegLedger", orgRegLedgerCollection],
  ["organizationFunds", organizationFundsCollection],
  ["organizationLeadership", organizationLeadershipCollection],
  ["organizationLeadershipElections", organizationLeadershipElectionsCollection],
  ["organizationLegislation", organizationLegislationCollection],
  ["organizationMembershipProposals", organizationMembershipProposalsCollection],
  ["organizationMemberships", organizationMembershipsCollection],
];

it.each(adapters)("opens %s on the supplied source", (name, open) => {
  const expectedHandle = { name };
  const collection = vi.fn(() => expectedHandle);
  const source = { collection } as unknown as CollectionSource;
  const handle = open(source);

  expect(collection).toHaveBeenCalledExactlyOnceWith(name);
  expect(handle).toBe(expectedHandle);
});
