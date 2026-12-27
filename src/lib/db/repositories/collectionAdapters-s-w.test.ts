import { expect, it, vi } from "vitest";
import { savingsAccountsCollection } from "./savingsAccounts";
import { savingsLedgerCollection } from "./savingsLedger";
import { scotusNominationsCollection } from "./scotusNominations";
import { seatsCollection } from "./seats";
import { seedDiagnosticBaselinesCollection } from "./seedDiagnosticBaselines";
import { seedDiagnosticsCollection } from "./seedDiagnostics";
import { senateLeadershipElectionsCollection } from "./senateLeadershipElections";
import { senateLeadershipNominationsCollection } from "./senateLeadershipNominations";
import { sentNewsDedupCollection } from "./sentNewsDedup";
import { sentimentPulsesCollection } from "./sentimentPulses";
import { settlementCrisesCollection } from "./settlementCrises";
import { shareListingsCollection } from "./shareListings";
import { shareOffersCollection } from "./shareOffers";
import { shareOrdersCollection } from "./shareOrders";
import { shareTradeHistoryCollection } from "./shareTradeHistory";
import { simRunsCollection } from "./simRuns";
import { singleplayerRuntimeCollection } from "./singleplayerRuntime";
import { slateCandidatesCollection } from "./slateCandidates";
import { sourceFenceConsumptionsCollection } from "./sourceFenceConsumptions";
import { sourceFenceReceiptsCollection } from "./sourceFenceReceipts";
import { sourcingNetworkLoadCollection } from "./sourcingNetworkLoad";
import { sovereignCouponClaimsCollection } from "./sovereignCouponClaims";
import { sovereignCrisisDecisionsCollection } from "./sovereignCrisisDecisions";
import { speakerElectionsCollection } from "./speakerElections";
import { speakerNominationsCollection } from "./speakerNominations";
import { speakerVacateMotionsCollection } from "./speakerVacateMotions";
import { sphereFlowLedgerCollection } from "./sphereFlowLedger";
import { sphereMembershipsCollection } from "./sphereMemberships";
import { stateApprovalHistoryCollection } from "./stateApprovalHistory";
import { stateBaselinesCollection } from "./stateBaselines";
import { stateBillsCollection } from "./stateBills";
import { stateBudgetsCollection } from "./stateBudgets";
import { stateDemographicTurnoutCollection } from "./stateDemographicTurnout";
import { stateDemographicsCollection } from "./stateDemographics";
import { stateDemographicsBackupCollection } from "./stateDemographicsBackup";
import { stateMetricsCollection } from "./stateMetrics";
import { statePartyCandidatesCollection } from "./statePartyCandidates";
import { statePartyElectionsCollection } from "./statePartyElections";
import { statePartyOrgCollection } from "./statePartyOrg";
import { statePartyVotesCollection } from "./statePartyVotes";
import { statePoliciesCollection } from "./statePolicies";
import { stateRegistrationPoolCollection } from "./stateRegistrationPool";
import { stateResourceCapacityCollection } from "./stateResourceCapacity";
import { statesCollection } from "./states";
import { stimulusCheckProgramsCollection } from "./stimulusCheckPrograms";
import { stockExchangeSnapshotsCollection } from "./stockExchangeSnapshots";
import { strategicSectorDesignationsCollection } from "./strategicSectorDesignations";
import { subsidiesCollection } from "./subsidies";
import { suggestionCommentsCollection } from "./suggestionComments";
import { suggestionReadsCollection } from "./suggestionReads";
import { suggestionsCollection } from "./suggestions";
import { supplyAgreementsCollection } from "./supplyAgreements";
import { supplyListingsCollection } from "./supplyListings";
import { supremeCourtSeatsCollection } from "./supremeCourtSeats";
import { suspiciousCharactersCollection } from "./suspiciousCharacters";
import { systemSettingsCollection } from "./systemSettings";
import { systemTagsCollection } from "./systemTags";
import { tariffsCollection } from "./tariffs";
import { ticketsCollection } from "./tickets";
import { tradeEmbargoesCollection } from "./tradeEmbargoes";
import { tradeFlowSnapshotsCollection } from "./tradeFlowSnapshots";
import { tradeHistoryCollection } from "./tradeHistory";
import { treasuryTransactionsCollection } from "./treasuryTransactions";
import { trucesCollection } from "./truces";
import { turnLogsCollection } from "./turnLogs";
import { turnWorkerControlCollection } from "./turnWorkerControl";
import { ukBudgetsCollection } from "./ukBudgets";
import { ukCabinetCooldownsCollection } from "./ukCabinetCooldowns";
import { ukCommonsVacanciesCollection } from "./ukCommonsVacancies";
import { ukDevolutionCollection } from "./ukDevolution";
import { ukGovernmentCollection } from "./ukGovernment";
import { ukJudicialReviewCasesCollection } from "./ukJudicialReviewCases";
import { ukLeadershipChallengesCollection } from "./ukLeadershipChallenges";
import { ukNhsStateCollection } from "./ukNhsState";
import { ukPartyConferencesCollection } from "./ukPartyConferences";
import { ukPartyLeadershipCollection } from "./ukPartyLeadership";
import { ukPartyPlatformsCollection } from "./ukPartyPlatforms";
import { ukRecallPetitionsCollection } from "./ukRecallPetitions";
import { unifiedOidcFlowsCollection } from "./unifiedOidcFlows";
import { unifiedSessionsCollection } from "./unifiedSessions";
import { unionEndorsementsCollection } from "./unionEndorsements";
import { unionLeaderVotesCollection } from "./unionLeaderVotes";
import { unionOrganizersCollection } from "./unionOrganizers";
import { unionsCollection } from "./unions";
import { userApiKeysCollection } from "./userApiKeys";
import { userSubscriptionsCollection } from "./userSubscriptions";
import { vietnamEscalationCollection } from "./vietnamEscalation";
import { wealthListHistoryCollection } from "./wealthListHistory";
import { wealthListSnapshotsCollection } from "./wealthListSnapshots";
import { wikiPagesCollection } from "./wikiPages";
import { wikiTemplatesCollection } from "./wikiTemplates";
import { wireEventsCollection } from "./wireEvents";
import { worldAccessCodesCollection } from "./worldAccessCodes";
import { worldAccessGrantsCollection } from "./worldAccessGrants";
import { worldEntityStatesCollection } from "./worldEntityStates";
import type { CollectionSource } from "./source";

const adapters: [name: string, open: (source: CollectionSource) => unknown][] = [
  ["savingsAccounts", savingsAccountsCollection],
  ["savingsLedger", savingsLedgerCollection],
  ["scotusNominations", scotusNominationsCollection],
  ["seats", seatsCollection],
  ["seedDiagnosticBaselines", seedDiagnosticBaselinesCollection],
  ["seedDiagnostics", seedDiagnosticsCollection],
  ["senateLeadershipElections", senateLeadershipElectionsCollection],
  ["senateLeadershipNominations", senateLeadershipNominationsCollection],
  ["sentNewsDedup", sentNewsDedupCollection],
  ["sentimentPulses", sentimentPulsesCollection],
  ["settlementCrises", settlementCrisesCollection],
  ["shareListings", shareListingsCollection],
  ["shareOffers", shareOffersCollection],
  ["shareOrders", shareOrdersCollection],
  ["shareTradeHistory", shareTradeHistoryCollection],
  ["simRuns", simRunsCollection],
  ["singleplayerRuntime", singleplayerRuntimeCollection],
  ["slateCandidates", slateCandidatesCollection],
  ["sourceFenceConsumptions", sourceFenceConsumptionsCollection],
  ["sourceFenceReceipts", sourceFenceReceiptsCollection],
  ["sourcingNetworkLoad", sourcingNetworkLoadCollection],
  ["sovereignCouponClaims", sovereignCouponClaimsCollection],
  ["sovereignCrisisDecisions", sovereignCrisisDecisionsCollection],
  ["speakerElections", speakerElectionsCollection],
  ["speakerNominations", speakerNominationsCollection],
  ["speakerVacateMotions", speakerVacateMotionsCollection],
  ["sphereFlowLedger", sphereFlowLedgerCollection],
  ["sphereMemberships", sphereMembershipsCollection],
  ["stateApprovalHistory", stateApprovalHistoryCollection],
  ["stateBaselines", stateBaselinesCollection],
  ["stateBills", stateBillsCollection],
  ["stateBudgets", stateBudgetsCollection],
  ["stateDemographicTurnout", stateDemographicTurnoutCollection],
  ["stateDemographics", stateDemographicsCollection],
  ["stateDemographicsBackup", stateDemographicsBackupCollection],
  ["stateMetrics", stateMetricsCollection],
  ["statePartyCandidates", statePartyCandidatesCollection],
  ["statePartyElections", statePartyElectionsCollection],
  ["statePartyOrg", statePartyOrgCollection],
  ["statePartyVotes", statePartyVotesCollection],
  ["statePolicies", statePoliciesCollection],
  ["stateRegistrationPool", stateRegistrationPoolCollection],
  ["stateResourceCapacity", stateResourceCapacityCollection],
  ["states", statesCollection],
  ["stimulusCheckPrograms", stimulusCheckProgramsCollection],
  ["stockExchangeSnapshots", stockExchangeSnapshotsCollection],
  ["strategicSectorDesignations", strategicSectorDesignationsCollection],
  ["subsidies", subsidiesCollection],
  ["suggestionComments", suggestionCommentsCollection],
  ["suggestionReads", suggestionReadsCollection],
  ["suggestions", suggestionsCollection],
  ["supplyAgreements", supplyAgreementsCollection],
  ["supplyListings", supplyListingsCollection],
  ["supremeCourtSeats", supremeCourtSeatsCollection],
  ["suspiciousCharacters", suspiciousCharactersCollection],
  ["systemSettings", systemSettingsCollection],
  ["systemTags", systemTagsCollection],
  ["tariffs", tariffsCollection],
  ["tickets", ticketsCollection],
  ["tradeEmbargoes", tradeEmbargoesCollection],
  ["tradeFlowSnapshots", tradeFlowSnapshotsCollection],
  ["tradeHistory", tradeHistoryCollection],
  ["treasuryTransactions", treasuryTransactionsCollection],
  ["truces", trucesCollection],
  ["turnLogs", turnLogsCollection],
  ["turnWorkerControl", turnWorkerControlCollection],
  ["ukBudgets", ukBudgetsCollection],
  ["ukCabinetCooldowns", ukCabinetCooldownsCollection],
  ["ukCommonsVacancies", ukCommonsVacanciesCollection],
  ["ukDevolution", ukDevolutionCollection],
  ["ukGovernment", ukGovernmentCollection],
  ["ukJudicialReviewCases", ukJudicialReviewCasesCollection],
  ["ukLeadershipChallenges", ukLeadershipChallengesCollection],
  ["ukNhsState", ukNhsStateCollection],
  ["ukPartyConferences", ukPartyConferencesCollection],
  ["ukPartyLeadership", ukPartyLeadershipCollection],
  ["ukPartyPlatforms", ukPartyPlatformsCollection],
  ["ukRecallPetitions", ukRecallPetitionsCollection],
  ["unifiedOidcFlows", unifiedOidcFlowsCollection],
  ["unifiedSessions", unifiedSessionsCollection],
  ["unionEndorsements", unionEndorsementsCollection],
  ["unionLeaderVotes", unionLeaderVotesCollection],
  ["unionOrganizers", unionOrganizersCollection],
  ["unions", unionsCollection],
  ["userApiKeys", userApiKeysCollection],
  ["userSubscriptions", userSubscriptionsCollection],
  ["vietnamEscalation", vietnamEscalationCollection],
  ["wealthListHistory", wealthListHistoryCollection],
  ["wealthListSnapshots", wealthListSnapshotsCollection],
  ["wikiPages", wikiPagesCollection],
  ["wikiTemplates", wikiTemplatesCollection],
  ["wireEvents", wireEventsCollection],
  ["worldAccessCodes", worldAccessCodesCollection],
  ["worldAccessGrants", worldAccessGrantsCollection],
  ["worldEntityStates", worldEntityStatesCollection],
];

it.each(adapters)("opens %s on the supplied source", (name, open) => {
  const expectedHandle = { name };
  const collection = vi.fn(() => expectedHandle);
  const source = { collection } as unknown as CollectionSource;
  const handle = open(source);

  expect(collection).toHaveBeenCalledExactlyOnceWith(name);
  expect(handle).toBe(expectedHandle);
});
