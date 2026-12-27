import { expect, it, vi } from "vitest";
import { cabinetMembersCollection } from "./cabinetMembers";
import { cabinetNominationsCollection } from "./cabinetNominations";
import { cabinetSettingsCollection } from "./cabinetSettings";
import { campaignFieldOfficesCollection } from "./campaignFieldOffices";
import { campaignsCollection } from "./campaigns";
import { capacityDecisionFunnelsCollection } from "./capacityDecisionFunnels";
import { capitalActionLogsCollection } from "./capitalActionLogs";
import { casinoHighLowSessionsCollection } from "./casinoHighLowSessions";
import { casinoRoundsCollection } from "./casinoRounds";
import { caucusChairCandidatesCollection } from "./caucusChairCandidates";
import { caucusChairElectionsCollection } from "./caucusChairElections";
import { caucusChairVotesCollection } from "./caucusChairVotes";
import { caucusMembershipsCollection } from "./caucusMemberships";
import { caucusPolicyPositionsCollection } from "./caucusPolicyPositions";
import { caucusesCollection } from "./caucuses";
import { centralLoginShadowEventsCollection } from "./centralLoginShadowEvents";
import { changelogSentHistoryCollection } from "./changelogSentHistory";
import { characterAchievementsCollection } from "./characterAchievements";
import { characterStateOrgCollection } from "./characterStateOrg";
import { charactersCollection } from "./characters";
import { checkpointRunsCollection } from "./checkpointRuns";
import { clientDiagnosticsCollection } from "./clientDiagnostics";
import { clientSimulationStatisticsCollection } from "./clientSimulationStatistics";
import { climateFeedbackStateCollection } from "./climateFeedbackState";
import { coalitionsCollection } from "./coalitions";
import { coldWarTensionCollection } from "./coldWarTension";
import { collectiveAgreementsCollection } from "./collectiveAgreements";
import { committeeAssignmentsCollection } from "./committeeAssignments";
import { committeeProposalsCollection } from "./committeeProposals";
import { commodityFlowsCollection } from "./commodityFlows";
import { commodityPriceHistoryCollection } from "./commodityPriceHistory";
import { commodityPricesCollection } from "./commodityPrices";
import { commodityQualityCollection } from "./commodityQuality";
import { commoditySourcingFlowsCollection } from "./commoditySourcingFlows";
import { confidenceVotesCollection } from "./confidenceVotes";
import { conflictCapacityObligationsCollection } from "./conflictCapacityObligations";
import { conflictCivilianLossHistoryCollection } from "./conflictCivilianLossHistory";
import { conflictsCollection } from "./conflicts";
import { congressLeadersCollection } from "./congressLeaders";
import { congressionalDistrictsCollection } from "./congressionalDistricts";
import { constitutionalChallengesCollection } from "./constitutionalChallenges";
import { contestRoundsCollection } from "./contestRounds";
import { corporateSectorsCollection } from "./corporateSectors";
import { corporationCeoVotesCollection } from "./corporationCeoVotes";
import { corporationCountryHistoryCollection } from "./corporationCountryHistory";
import { corporationExitsCollection } from "./corporationExits";
import { corporationHistoryCollection } from "./corporationHistory";
import { corporationPortfolioHistoryCollection } from "./corporationPortfolioHistory";
import { corporationPrivatizationVotesCollection } from "./corporationPrivatizationVotes";
import { corporationShareInvitesCollection } from "./corporationShareInvites";
import { corporationVotesCollection } from "./corporationVotes";
import { corporationsCollection } from "./corporations";
import { countersCollection } from "./counters";
import { countiesCollection } from "./counties";
import { countryAlignmentsCollection } from "./countryAlignments";
import { countryGameStatesCollection } from "./countryGameStates";
import { countryHistoryCollection } from "./countryHistory";
import { countryLeaderStatesCollection } from "./countryLeaderStates";
import { countryStateCollection } from "./countryState";
import { cppccChairElectionsCollection } from "./cppccChairElections";
import { cppccChairNominationsCollection } from "./cppccChairNominations";
import { crisesCollection } from "./crises";
import { crisisAidCommitmentsCollection } from "./crisisAidCommitments";
import { crisisAlertStateCollection } from "./crisisAlertState";
import { crisisAutoCooldownsCollection } from "./crisisAutoCooldowns";
import { crisisDetectorStreaksCollection } from "./crisisDetectorStreaks";
import { crisisInteractionsCollection } from "./crisisInteractions";
import { crisisLeverUsesCollection } from "./crisisLeverUses";
import { cronLocksCollection } from "./cronLocks";
import { currencyOrdersCollection } from "./currencyOrders";
import { customInternationalOrganizationsCollection } from "./customInternationalOrganizations";
import type { CollectionSource } from "./source";

const adapters: [name: string, open: (source: CollectionSource) => unknown][] = [
  ["cabinetMembers", cabinetMembersCollection],
  ["cabinetNominations", cabinetNominationsCollection],
  ["cabinetSettings", cabinetSettingsCollection],
  ["campaignFieldOffices", campaignFieldOfficesCollection],
  ["campaigns", campaignsCollection],
  ["capacityDecisionFunnels", capacityDecisionFunnelsCollection],
  ["capitalActionLogs", capitalActionLogsCollection],
  ["casinoHighLowSessions", casinoHighLowSessionsCollection],
  ["casinoRounds", casinoRoundsCollection],
  ["caucusChairCandidates", caucusChairCandidatesCollection],
  ["caucusChairElections", caucusChairElectionsCollection],
  ["caucusChairVotes", caucusChairVotesCollection],
  ["caucusMemberships", caucusMembershipsCollection],
  ["caucusPolicyPositions", caucusPolicyPositionsCollection],
  ["caucuses", caucusesCollection],
  ["centralLoginShadowEvents", centralLoginShadowEventsCollection],
  ["changelogSentHistory", changelogSentHistoryCollection],
  ["characterAchievements", characterAchievementsCollection],
  ["characterStateOrg", characterStateOrgCollection],
  ["characters", charactersCollection],
  ["checkpointRuns", checkpointRunsCollection],
  ["clientDiagnostics", clientDiagnosticsCollection],
  ["clientSimulationStatistics", clientSimulationStatisticsCollection],
  ["climateFeedbackState", climateFeedbackStateCollection],
  ["coalitions", coalitionsCollection],
  ["coldWarTension", coldWarTensionCollection],
  ["collectiveAgreements", collectiveAgreementsCollection],
  ["committeeAssignments", committeeAssignmentsCollection],
  ["committeeProposals", committeeProposalsCollection],
  ["commodityFlows", commodityFlowsCollection],
  ["commodityPriceHistory", commodityPriceHistoryCollection],
  ["commodityPrices", commodityPricesCollection],
  ["commodityQuality", commodityQualityCollection],
  ["commoditySourcingFlows", commoditySourcingFlowsCollection],
  ["confidenceVotes", confidenceVotesCollection],
  ["conflictCapacityObligations", conflictCapacityObligationsCollection],
  ["conflictCivilianLossHistory", conflictCivilianLossHistoryCollection],
  ["conflicts", conflictsCollection],
  ["congressLeaders", congressLeadersCollection],
  ["congressionalDistricts", congressionalDistrictsCollection],
  ["constitutionalChallenges", constitutionalChallengesCollection],
  ["contestRounds", contestRoundsCollection],
  ["corporateSectors", corporateSectorsCollection],
  ["corporationCeoVotes", corporationCeoVotesCollection],
  ["corporationCountryHistory", corporationCountryHistoryCollection],
  ["corporationExits", corporationExitsCollection],
  ["corporationHistory", corporationHistoryCollection],
  ["corporationPortfolioHistory", corporationPortfolioHistoryCollection],
  ["corporationPrivatizationVotes", corporationPrivatizationVotesCollection],
  ["corporationShareInvites", corporationShareInvitesCollection],
  ["corporationVotes", corporationVotesCollection],
  ["corporations", corporationsCollection],
  ["counters", countersCollection],
  ["counties", countiesCollection],
  ["countryAlignments", countryAlignmentsCollection],
  ["countryGameStates", countryGameStatesCollection],
  ["countryHistory", countryHistoryCollection],
  ["countryLeaderStates", countryLeaderStatesCollection],
  ["countryState", countryStateCollection],
  ["cppccChairElections", cppccChairElectionsCollection],
  ["cppccChairNominations", cppccChairNominationsCollection],
  ["crises", crisesCollection],
  ["crisisAidCommitments", crisisAidCommitmentsCollection],
  ["crisisAlertState", crisisAlertStateCollection],
  ["crisisAutoCooldowns", crisisAutoCooldownsCollection],
  ["crisisDetectorStreaks", crisisDetectorStreaksCollection],
  ["crisisInteractions", crisisInteractionsCollection],
  ["crisisLeverUses", crisisLeverUsesCollection],
  ["cronLocks", cronLocksCollection],
  ["currencyOrders", currencyOrdersCollection],
  ["customInternationalOrganizations", customInternationalOrganizationsCollection],
];

it.each(adapters)("opens %s on the supplied source", (name, open) => {
  const expectedHandle = { name };
  const collection = vi.fn(() => expectedHandle);
  const source = { collection } as unknown as CollectionSource;
  const handle = open(source);

  expect(collection).toHaveBeenCalledExactlyOnceWith(name);
  expect(handle).toBe(expectedHandle);
});
