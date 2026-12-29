/**
 * Seed implementations for admin routes, CLI wrappers, and bootstrap.
 * Orchestration: `runSeed` (US reference core) + per-target helpers below.
 * See `docs/engineering/seed-bootstrap-call-graph.md` for admin seed vs setup vs bootstrap.
 */
export { runSeed, type RunSeedOptions } from "./runCoreSeed";
export { seedRegistrationLanes } from "./seedRegistrationLanes";
export { seedStates } from "./seedStates";
export { seedPolicies } from "./seedPolicies";
export { seedDemographics } from "./seedDemographics";
export { seedGameConfig } from "./seedGameConfig";
export { seedParties, seedStatePartyOrg } from "./seedParties";
export { seedRegionMetrics } from "./seedRegionMetrics";
export { seedLegislationTypes } from "./seedLegislationTypes";
export { seedAchievements } from "./seedAchievements";
export { seedForex } from "./seedForex";
export { seedCommodityPrices } from "./seedCommodityPrices";
export { seedUkLegislation } from "@/lib/countries/uk/seedLegislation";
export { seedStatePolicies } from "./seedStatePolicies";
export { seedBudgets } from "./seedBudgets";
export { seedUkBudgets } from "@/lib/countries/uk/seedBudgets";
export { seedJpBudgets } from "@/lib/countries/jp/seedBudgets";
export { seedSovereignBondInstruments } from "./seedSovereignBondInstruments";
export { seedSeats } from "./seedSeats";
export { seedPartyBudgets } from "./seedPartyBudgets";
export { seedUnions } from "./seedUnions";
export { seedScotus } from "@/lib/scotus/seedScotus";
export { seedStateResourceCapacity } from "./seedStateResourceCapacity";
export { seedStateSectorSpecializations } from "./seedStateSectorSpecializations";
export {
  seedIndexes,
  seedCoreIndexes,
  seedActivityIndexes,
  seedCabinetIndexes,
  seedPerfIndexes,
  seedSlowQueryIndexes,
  seedSearchIndexes,
  seedInternationalOrganizationIndexes,
  seedWriteGuardIndexes,
  seedPartyNppReworkIndexes,
  seedSovereignDefaultIndexes,
  seedObservabilityIndexes,
  seedFinancialTxLogIndexes,
  seedLedgerIndexes,
  seedCommodityPriceIndexes,
  seedIndexFundIndexes,
  seedApiAccessIndexes,
  seedSettlementIndexes,
} from "./seedIndexes";
export { seedCountyMapData } from "./seedMapData";
export {
  seedUKRegions,
  seedUKParties,
  seedUKDemographics,
  seedUKStatePartyOrg,
  seedUKStateMetrics,
  seedUKBaselines,
  removeLegacyUKCeremonialIdentity,
  seedUKRegionalCouncil,
  seedNIParties,
  seedUKElections,
  seedUKGovernors2020,
  seedUKGovernors1992,
} from "./seedUK";

export {
  seedJPRegions,
  seedJPParties,
  seedJPDemographics,
  seedJPStatePartyOrg,
  seedJPStateMetrics,
  seedJPBaselines,
  seedJPGovernmentFormation,
  removeLegacyJPCeremonialIdentity,
  seedJPGovernors2020,
  seedJPGovernors1991,
} from "./seedJP";

export {
  seedDERegions,
  seedDEParties,
  seedDEDemographics,
  seedDEStatePartyOrg,
  seedDEStateMetrics,
  seedDEBaselines,
  seedDEGovernmentFormation,
  seedDEElections,
  seedDEBundestag2021,
  seedDEMinisterPresidents2020,
} from "./seedDE";
export { seedDeBudgets } from "./seedDeBudgets";
export { seedInternationalOrganizations } from "./seedInternationalOrganizations";

export {
  seedIERegions,
  seedIEParties,
  seedIEDemographics,
  seedIEStatePartyOrg,
  seedIEStateMetrics,
  seedIEBaselines,
  seedIEGovernmentFormation,
  ensureMissingIEStatePartyOrgRows,
} from "./seedIE";
export { seedIeBudgets } from "./seedIeBudgets";

export {
  seedBRRegions,
  seedBRParties,
  seedBRDemographics,
  seedBRStatePartyOrg,
  seedBRStateMetrics,
  seedBRBaselines,
  seedBRGovernmentFormation,
} from "./seedBR";
export { seedBrBudgets } from "./seedBrBudgets";

export {
  seedCNRegions,
  seedCNParties,
  seedCNDemographics,
  seedCNStateMetrics,
  seedCNBaselines,
  seedCNGovernmentFormation,
  seedCnStatePartyOrg,
} from "./seedCN";
export { seedCnBudgets } from "./seedCnBudgets";
export { seedRuBudgets } from "@/lib/countries/ru/seedRuBudgets";
export { seedUkrBudgets } from "./seedUkrBudgets";
export { seedUKR2027, seedUKRGovernmentFormation } from "./seedUKR2027";
export { seedInBudgets } from "./seedInBudgets";
export { seedIN2027, seedINGovernmentFormation } from "./seedIN2027";
export { seedAuBudgets } from "./seedAuBudgets";
export { seedAU2027, seedAUGovernmentFormation } from "./seedAU2027";
export { seedKrBudgets } from "./seedKrBudgets";
export { seedKR2027, seedKRGovernmentFormation } from "./seedKR2027";
export { seedTwBudgets } from "./seedTwBudgets";
export { seedTW2027, seedTWGovernmentFormation } from "./seedTW2027";
export { seedSaBudgets } from "./seedSaBudgets";
export { seedSA2027, seedSAGovernmentFormation } from "./seedSA2027";
export { seedIrBudgets } from "./seedIrBudgets";
export { seedIR2027, seedIRGovernmentFormation } from "./seedIR2027";
export { seedMxBudgets } from "./seedMxBudgets";
export { seedMX2027, seedMXGovernmentFormation } from "./seedMX2027";
export { seedZaBudgets } from "./seedZaBudgets";
export { seedZA2027, seedZAGovernmentFormation } from "./seedZA2027";
export { seedArBudgets } from "./seedArBudgets";
export { seedAR2027, seedARGovernmentFormation } from "./seedAR2027";
export { seedRussiaUkraineWar2027 } from "./seedRussiaUkraineWar2027";
export { seedFrBudgets } from "./seedFrBudgets";
export { seedItBudgets } from "./seedItBudgets";
export { seedEsBudgets } from "./seedEsBudgets";
export { seedSeBudgets } from "./seedSeBudgets";
export { seedTrBudgets } from "./seedTrBudgets";
export { seedGrBudgets } from "./seedGrBudgets";
export { seedAtBudgets } from "./seedAtBudgets";
export { seedFiBudgets } from "./seedFiBudgets";
export { seedDdBudgets } from "./seedDdBudgets";
export { seedCaBudgets } from "./seedCaBudgets";
export { seedCNWiki } from "./seedCNWiki";
export { seedNGWiki } from "./seedNGWiki";
export { seedPLGovernmentFormation } from "./seedModernTransitionCountries";

export {
  seedRURegions,
  seedRUParties,
  seedRUDemographics,
  seedRUStateMetrics,
  seedRUBaselines,
  seedRUGovernmentFormation,
} from "./seedRU";
export { seedRuStatePartyOrg } from "@/lib/countries/ru/seedRuStatePartyOrg";
export { seedDdStatePartyOrg } from "./seedDdStatePartyOrg";
export { seedEasternBlocStatePartyOrg } from "./seedEasternBlocStatePartyOrg";
export {
  seedFRRegions,
  seedFRParties,
  seedFRDemographics,
  seedFRStateMetrics,
  seedFRBaselines,
  seedFRGovernmentFormation,
} from "./seedFR";
export {
  seedITRegions,
  seedITParties,
  seedITDemographics,
  seedITStateMetrics,
  seedITBaselines,
  seedITGovernmentFormation,
} from "./seedIT";
export {
  seedESRegions,
  seedESParties,
  seedESDemographics,
  seedESStateMetrics,
  seedESBaselines,
} from "./seedES";
export {
  seedSERegions,
  seedSEParties,
  seedSEDemographics,
  seedSEStateMetrics,
  seedSEBaselines,
  seedSEGovernmentFormation,
} from "./seedSE";
export {
  seedTRRegions,
  seedTRParties,
  seedTRDemographics,
  seedTRStateMetrics,
  seedTRBaselines,
  seedTRGovernmentFormation,
} from "./seedTR";
export {
  seedGRRegions,
  seedGRParties,
  seedGRDemographics,
  seedGRStateMetrics,
  seedGRBaselines,
} from "./seedGR";
export {
  seedATRegions,
  seedATParties,
  seedATDemographics,
  seedATStateMetrics,
  seedATBaselines,
} from "./seedAT";
export {
  seedFIRegions,
  seedFIParties,
  seedFIDemographics,
  seedFIStateMetrics,
  seedFIBaselines,
} from "./seedFI";
export {
  seedDDRegions,
  seedDDParties,
  seedDDDemographics,
  seedDDStateMetrics,
  seedDDBaselines,
  seedDDGovernmentFormation,
} from "./seedDD";

export {
  seedNGRegions,
  seedNGParties,
  seedNGDemographics,
  seedNGStatePartyOrg,
  seedNGStateMetrics,
  seedNGBaselines,
  seedNGGovernmentFormation,
  seedNGGovernors,
} from "./seedNG";
export { seedNgBudgets } from "./seedNgBudgets";
export { seedUSGovernmentFormation } from "./seedUS";
