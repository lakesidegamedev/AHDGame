import { expect, it, vi } from "vitest";
import { defenceContractsCollection } from "./defenceContracts";
import { defenceProcurementAllocationsCollection } from "./defenceProcurementAllocations";
import { demographicConfigOverridesCollection } from "./demographicConfigOverrides";
import { demographicDefaultsCollection } from "./demographicDefaults";
import { demographicFlowProjectionsCollection } from "./demographicFlowProjections";
import { demographicFlowReceiptsCollection } from "./demographicFlowReceipts";
import { depositInsuranceFundsCollection } from "./depositInsuranceFunds";
import { diagnosticsCollection } from "./diagnostics";
import { discordBotFundsCollection } from "./discordBotFunds";
import { docketCasesCollection } from "./docketCases";
import { economicVitalSignsCollection } from "./economicVitalSigns";
import { economyResetPlansCollection } from "./economyResetPlans";
import { electedOfficialsCollection } from "./electedOfficials";
import { electionCandidatesCollection } from "./electionCandidates";
import { electionResultSnapshotsCollection } from "./electionResultSnapshots";
import { electionVoteTalliesCollection } from "./electionVoteTallies";
import { electionsCollection } from "./elections";
import { electoratePriorityOverridesCollection } from "./electoratePriorityOverrides";
import { emailChangesCollection } from "./emailChanges";
import { embargoCooldownsCollection } from "./embargoCooldowns";
import { enactedLawsCollection } from "./enactedLaws";
import { equityLiquidityFacilitySnapshotsCollection } from "./equityLiquidityFacilitySnapshots";
import { equityMarketPoolsCollection } from "./equityMarketPools";
import { eventDefinitionsCollection } from "./eventDefinitions";
import { exchangeRatesCollection } from "./exchangeRates";
import { executiveEndorsementsCollection } from "./executiveEndorsements";
import { extractionContractsCollection } from "./extractionContracts";
import { federalBudgetSnapshotsCollection } from "./federalBudgetSnapshots";
import { federationArchivedPoliticalRowsCollection } from "./federationArchivedPoliticalRows";
import { federationArchivedPublicCorporationsCollection } from "./federationArchivedPublicCorporations";
import { federationArchivedRegionRowsCollection } from "./federationArchivedRegionRows";
import { federationContinuingServiceTurnsCollection } from "./federationContinuingServiceTurns";
import { federationCustodyRecordsCollection } from "./federationCustodyRecords";
import { federationFacilityClaimsCollection } from "./federationFacilityClaims";
import { federationFacilityPaymentTurnsCollection } from "./federationFacilityPaymentTurns";
import { federationFiscalAccountsCollection } from "./federationFiscalAccounts";
import { federationLegacyServiceTurnsCollection } from "./federationLegacyServiceTurns";
import { federationPoliticalProposalsCollection } from "./federationPoliticalProposals";
import { federationPreparedEffectsCollection } from "./federationPreparedEffects";
import { federationPrivateFirmHoldsCollection } from "./federationPrivateFirmHolds";
import { federationPublicCorporationRebasesCollection } from "./federationPublicCorporationRebases";
import { federationPublicationPreparationsCollection } from "./federationPublicationPreparations";
import { federationRatificationsCollection } from "./federationRatifications";
import { federationRelocationsCollection } from "./federationRelocations";
import { federationResidentHoldsCollection } from "./federationResidentHolds";
import { federationSettlementApplicationsCollection } from "./federationSettlementApplications";
import { federationSettlementIntentsCollection } from "./federationSettlementIntents";
import { feedbackCollection } from "./feedback";
import { financialCrisisBankActionsCollection } from "./financialCrisisBankActions";
import { financialCrisisCreditHistoryCollection } from "./financialCrisisCreditHistory";
import { financialCrisisFiscalActionsCollection } from "./financialCrisisFiscalActions";
import { fomcNominationsCollection } from "./fomcNominations";
import { formulaGrantsCollection } from "./formulaGrants";
import { fundFloatSettlementsCollection } from "./fundFloatSettlements";
import { gameConfigCollection } from "./gameConfig";
import { gameHealthSnapshotsCollection } from "./gameHealthSnapshots";
import { gameStateCollection } from "./gameState";
import { globalAlertsCollection } from "./globalAlerts";
import { governmentAccountabilityCollection } from "./governmentAccountability";
import { governmentApprovalsCollection } from "./governmentApprovals";
import { governmentFormationVotesCollection } from "./governmentFormationVotes";
import { governmentFormationsCollection } from "./governmentFormations";
import { governmentTendersCollection } from "./governmentTenders";
import { governorAddressesCollection } from "./governorAddresses";
import { governorEndorsementsCollection } from "./governorEndorsements";
import { governorExecutiveOrdersCollection } from "./governorExecutiveOrders";
import { governorLegislationQueueCollection } from "./governorLegislationQueue";
import { governorOfficeStateCollection } from "./governorOfficeState";
import type { CollectionSource } from "./source";

const adapters: [name: string, open: (source: CollectionSource) => unknown][] = [
  ["defenceContracts", defenceContractsCollection],
  ["defenceProcurementAllocations", defenceProcurementAllocationsCollection],
  ["demographicConfigOverrides", demographicConfigOverridesCollection],
  ["demographicDefaults", demographicDefaultsCollection],
  ["demographicFlowProjections", demographicFlowProjectionsCollection],
  ["demographicFlowReceipts", demographicFlowReceiptsCollection],
  ["depositInsuranceFunds", depositInsuranceFundsCollection],
  ["diagnostics", diagnosticsCollection],
  ["discordBotFunds", discordBotFundsCollection],
  ["docketCases", docketCasesCollection],
  ["economicVitalSigns", economicVitalSignsCollection],
  ["economyResetPlans", economyResetPlansCollection],
  ["electedOfficials", electedOfficialsCollection],
  ["electionCandidates", electionCandidatesCollection],
  ["electionResultSnapshots", electionResultSnapshotsCollection],
  ["electionVoteTallies", electionVoteTalliesCollection],
  ["elections", electionsCollection],
  ["electoratePriorityOverrides", electoratePriorityOverridesCollection],
  ["emailChanges", emailChangesCollection],
  ["embargoCooldowns", embargoCooldownsCollection],
  ["enactedLaws", enactedLawsCollection],
  ["equityLiquidityFacilitySnapshots", equityLiquidityFacilitySnapshotsCollection],
  ["equityMarketPools", equityMarketPoolsCollection],
  ["eventDefinitions", eventDefinitionsCollection],
  ["exchangeRates", exchangeRatesCollection],
  ["executiveEndorsements", executiveEndorsementsCollection],
  ["extractionContracts", extractionContractsCollection],
  ["federalBudgetSnapshots", federalBudgetSnapshotsCollection],
  ["federationArchivedPoliticalRows", federationArchivedPoliticalRowsCollection],
  ["federationArchivedPublicCorporations", federationArchivedPublicCorporationsCollection],
  ["federationArchivedRegionRows", federationArchivedRegionRowsCollection],
  ["federationContinuingServiceTurns", federationContinuingServiceTurnsCollection],
  ["federationCustodyRecords", federationCustodyRecordsCollection],
  ["federationFacilityClaims", federationFacilityClaimsCollection],
  ["federationFacilityPaymentTurns", federationFacilityPaymentTurnsCollection],
  ["federationFiscalAccounts", federationFiscalAccountsCollection],
  ["federationLegacyServiceTurns", federationLegacyServiceTurnsCollection],
  ["federationPoliticalProposals", federationPoliticalProposalsCollection],
  ["federationPreparedEffects", federationPreparedEffectsCollection],
  ["federationPrivateFirmHolds", federationPrivateFirmHoldsCollection],
  ["federationPublicCorporationRebases", federationPublicCorporationRebasesCollection],
  ["federationPublicationPreparations", federationPublicationPreparationsCollection],
  ["federationRatifications", federationRatificationsCollection],
  ["federationRelocations", federationRelocationsCollection],
  ["federationResidentHolds", federationResidentHoldsCollection],
  ["federationSettlementApplications", federationSettlementApplicationsCollection],
  ["federationSettlementIntents", federationSettlementIntentsCollection],
  ["feedback", feedbackCollection],
  ["financialCrisisBankActions", financialCrisisBankActionsCollection],
  ["financialCrisisCreditHistory", financialCrisisCreditHistoryCollection],
  ["financialCrisisFiscalActions", financialCrisisFiscalActionsCollection],
  ["fomcNominations", fomcNominationsCollection],
  ["formulaGrants", formulaGrantsCollection],
  ["fundFloatSettlements", fundFloatSettlementsCollection],
  ["gameConfig", gameConfigCollection],
  ["gameHealthSnapshots", gameHealthSnapshotsCollection],
  ["gameState", gameStateCollection],
  ["globalAlerts", globalAlertsCollection],
  ["governmentAccountability", governmentAccountabilityCollection],
  ["governmentApprovals", governmentApprovalsCollection],
  ["governmentFormationVotes", governmentFormationVotesCollection],
  ["governmentFormations", governmentFormationsCollection],
  ["governmentTenders", governmentTendersCollection],
  ["governorAddresses", governorAddressesCollection],
  ["governorEndorsements", governorEndorsementsCollection],
  ["governorExecutiveOrders", governorExecutiveOrdersCollection],
  ["governorLegislationQueue", governorLegislationQueueCollection],
  ["governorOfficeState", governorOfficeStateCollection],
];

it.each(adapters)("opens %s on the supplied source", (name, open) => {
  const expectedHandle = { name };
  const collection = vi.fn(() => expectedHandle);
  const source = { collection } as unknown as CollectionSource;
  const handle = open(source);

  expect(collection).toHaveBeenCalledExactlyOnceWith(name);
  expect(handle).toBe(expectedHandle);
});
