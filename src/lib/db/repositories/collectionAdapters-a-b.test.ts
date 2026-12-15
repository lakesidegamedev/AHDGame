import { expect, it, vi } from "vitest";
import { achievementsCollection } from "./achievements";
import { acquisitionOffersCollection } from "./acquisitionOffers";
import { acquisitionSettlementsCollection } from "./acquisitionSettlements";
import { actionAuditLogCollection } from "./actionAuditLog";
import { actionLogsCollection } from "./actionLogs";
import { activityLogCollection } from "./activityLog";
import { adminLogsCollection } from "./adminLogs";
import { advertisingAgreementsCollection } from "./advertisingAgreements";
import { advertisingSettlementsCollection } from "./advertisingSettlements";
import { altClustersCollection } from "./altClusters";
import { altDigestStateCollection } from "./altDigestState";
import { altLinksCollection } from "./altLinks";
import { analyticsRecordsCollection } from "./analyticsRecords";
import { apiAbuseScansCollection } from "./apiAbuseScans";
import { apiAccessLogCollection } from "./apiAccessLog";
import { appliedWorldTransitionsCollection } from "./appliedWorldTransitions";
import { authSourceOwnershipProofsCollection } from "./authSourceOwnershipProofs";
import { balanceSnapshotCheckpointsCollection } from "./balanceSnapshotCheckpoints";
import { balanceSnapshotsCollection } from "./balanceSnapshots";
import { bankCharterHistoryCollection } from "./bankCharterHistory";
import { bankFailurePoliticalEventsCollection } from "./bankFailurePoliticalEvents";
import { bankGuaranteesCollection } from "./bankGuarantees";
import { bankLiquidityOperationsCollection } from "./bankLiquidityOperations";
import { bankLoansCollection } from "./bankLoans";
import { bankMoneyMovesCollection } from "./bankMoneyMoves";
import { bankTreasuryTradesCollection } from "./bankTreasuryTrades";
import { bankingLawsCollection } from "./bankingLaws";
import { bankingTelemetryCollection } from "./bankingTelemetry";
import { bannedDevicesCollection } from "./bannedDevices";
import { bannedIpsCollection } from "./bannedIps";
import { bargainingCampaignsCollection } from "./bargainingCampaigns";
import { bargainingRatificationBallotsCollection } from "./bargainingRatificationBallots";
import { battleDeclarationsCollection } from "./battleDeclarations";
import { battleReportsCollection } from "./battleReports";
import { bg1991ConstitutionalInitiativesCollection } from "./bg1991ConstitutionalInitiatives";
import { bg1991ConstitutionalProposalsCollection } from "./bg1991ConstitutionalProposals";
import { bg1991ListReplacementsCollection } from "./bg1991ListReplacements";
import { bgAssemblyOfficeArchivesCollection } from "./bgAssemblyOfficeArchives";
import { bgFoundingAssemblyCountsCollection } from "./bgFoundingAssemblyCounts";
import { bgFoundingAssemblyFilingLocksCollection } from "./bgFoundingAssemblyFilingLocks";
import { bgFoundingAssemblyOfficeArchivesCollection } from "./bgFoundingAssemblyOfficeArchives";
import { bgGrandConstituencyByElectionsCollection } from "./bgGrandConstituencyByElections";
import { bgOrdinaryElectionPlansCollection } from "./bgOrdinaryElectionPlans";
import { billDiscussionReactionsCollection } from "./billDiscussionReactions";
import { billDiscussionsCollection } from "./billDiscussions";
import { billWhipsCollection } from "./billWhips";
import { billsCollection } from "./bills";
import { blackjackPendingWagersCollection } from "./blackjackPendingWagers";
import { bondHistoryCollection } from "./bondHistory";
import { bondMarketPoolsCollection } from "./bondMarketPools";
import { bondSaleIntentsCollection } from "./bondSaleIntents";
import { botApiKeysCollection } from "./botApiKeys";
import { botApiRequestLogCollection } from "./botApiRequestLog";
import { broadcastDmsCollection } from "./broadcastDms";
import { bundestagspraesidentElectionsCollection } from "./bundestagspraesidentElections";
import { bundestagspraesidentNominationsCollection } from "./bundestagspraesidentNominations";
import type { CollectionSource } from "./source";

const adapters: [name: string, open: (source: CollectionSource) => unknown][] = [
  ["achievements", achievementsCollection],
  ["acquisitionOffers", acquisitionOffersCollection],
  ["acquisitionSettlements", acquisitionSettlementsCollection],
  ["actionAuditLog", actionAuditLogCollection],
  ["actionLogs", actionLogsCollection],
  ["activityLog", activityLogCollection],
  ["adminLogs", adminLogsCollection],
  ["advertisingAgreements", advertisingAgreementsCollection],
  ["advertisingSettlements", advertisingSettlementsCollection],
  ["altClusters", altClustersCollection],
  ["altDigestState", altDigestStateCollection],
  ["altLinks", altLinksCollection],
  ["analyticsRecords", analyticsRecordsCollection],
  ["apiAbuseScans", apiAbuseScansCollection],
  ["apiAccessLog", apiAccessLogCollection],
  ["appliedWorldTransitions", appliedWorldTransitionsCollection],
  ["authSourceOwnershipProofs", authSourceOwnershipProofsCollection],
  ["balanceSnapshotCheckpoints", balanceSnapshotCheckpointsCollection],
  ["balanceSnapshots", balanceSnapshotsCollection],
  ["bankCharterHistory", bankCharterHistoryCollection],
  ["bankFailurePoliticalEvents", bankFailurePoliticalEventsCollection],
  ["bankGuarantees", bankGuaranteesCollection],
  ["bankLiquidityOperations", bankLiquidityOperationsCollection],
  ["bankLoans", bankLoansCollection],
  ["bankMoneyMoves", bankMoneyMovesCollection],
  ["bankTreasuryTrades", bankTreasuryTradesCollection],
  ["bankingLaws", bankingLawsCollection],
  ["bankingTelemetry", bankingTelemetryCollection],
  ["bannedDevices", bannedDevicesCollection],
  ["bannedIps", bannedIpsCollection],
  ["bargainingCampaigns", bargainingCampaignsCollection],
  ["bargainingRatificationBallots", bargainingRatificationBallotsCollection],
  ["battleDeclarations", battleDeclarationsCollection],
  ["battleReports", battleReportsCollection],
  ["bg1991ConstitutionalInitiatives", bg1991ConstitutionalInitiativesCollection],
  ["bg1991ConstitutionalProposals", bg1991ConstitutionalProposalsCollection],
  ["bg1991ListReplacements", bg1991ListReplacementsCollection],
  ["bgAssemblyOfficeArchives", bgAssemblyOfficeArchivesCollection],
  ["bgFoundingAssemblyCounts", bgFoundingAssemblyCountsCollection],
  ["bgFoundingAssemblyFilingLocks", bgFoundingAssemblyFilingLocksCollection],
  ["bgFoundingAssemblyOfficeArchives", bgFoundingAssemblyOfficeArchivesCollection],
  ["bgGrandConstituencyByElections", bgGrandConstituencyByElectionsCollection],
  ["bgOrdinaryElectionPlans", bgOrdinaryElectionPlansCollection],
  ["billDiscussionReactions", billDiscussionReactionsCollection],
  ["billDiscussions", billDiscussionsCollection],
  ["billWhips", billWhipsCollection],
  ["bills", billsCollection],
  ["blackjackPendingWagers", blackjackPendingWagersCollection],
  ["bondHistory", bondHistoryCollection],
  ["bondMarketPools", bondMarketPoolsCollection],
  ["bondSaleIntents", bondSaleIntentsCollection],
  ["botApiKeys", botApiKeysCollection],
  ["botApiRequestLog", botApiRequestLogCollection],
  ["broadcastDms", broadcastDmsCollection],
  ["bundestagspraesidentElections", bundestagspraesidentElectionsCollection],
  ["bundestagspraesidentNominations", bundestagspraesidentNominationsCollection],
];

it.each(adapters)("opens %s on the supplied source", (name, open) => {
  const expectedHandle = { name };
  const collection = vi.fn(() => expectedHandle);
  const source = { collection } as unknown as CollectionSource;
  const handle = open(source);

  expect(collection).toHaveBeenCalledExactlyOnceWith(name);
  expect(handle).toBe(expectedHandle);
});
