import type { Collection, Document } from "mongodb";
import type { CollectionSource } from "../repositories/source";
import type { RegionCollectionName } from "@/lib/referendum/transfer/regionScopedCollections";
import { statePartyOrgCollection } from "../repositories/statePartyOrg";
import { seatsCollection } from "../repositories/seats";
import { characterStateOrgCollection } from "../repositories/characterStateOrg";
import { charactersCollection } from "../repositories/characters";
import { corporateSectorsCollection } from "../repositories/corporateSectors";
import { demographicDefaultsCollection } from "../repositories/demographicDefaults";
import { electionVoteTalliesCollection } from "../repositories/electionVoteTallies";
import { electionsCollection } from "../repositories/elections";
import { enactedLawsCollection } from "../repositories/enactedLaws";
import { getEnergyPlantsCollection } from "./energyPlants";
import { executiveEndorsementsCollection } from "../repositories/executiveEndorsements";
import { extractionContractsCollection } from "../repositories/extractionContracts";
import { governorAddressesCollection } from "../repositories/governorAddresses";
import { governorEndorsementsCollection } from "../repositories/governorEndorsements";
import { governorExecutiveOrdersCollection } from "../repositories/governorExecutiveOrders";
import { governorLegislationQueueCollection } from "../repositories/governorLegislationQueue";
import { governorOfficeStateCollection } from "../repositories/governorOfficeState";
import { infraProjectsCollection } from "../repositories/infraProjects";
import { macroMetricsCollection } from "../repositories/macroMetrics";
import { nppInfluenceAttemptsCollection } from "../repositories/nppInfluenceAttempts";
import { politicalMetricsCollection } from "../repositories/politicalMetrics";
import { prospectingSurveysCollection } from "../repositories/prospectingSurveys";
import { recruitmentSlatesCollection } from "../repositories/recruitmentSlates";
import { regionDemographicsCollection } from "../repositories/regionDemographics";
import { regionalBudgetsCollection } from "../repositories/regionalBudgets";
import { slateCandidatesCollection } from "../repositories/slateCandidates";
import { stateApprovalHistoryCollection } from "../repositories/stateApprovalHistory";
import { stateBillsCollection } from "../repositories/stateBills";
import { stateBudgetsCollection } from "../repositories/stateBudgets";
import { stateDemographicTurnoutCollection } from "../repositories/stateDemographicTurnout";
import { stateDemographicsCollection } from "../repositories/stateDemographics";
import { statePartyCandidatesCollection } from "../repositories/statePartyCandidates";
import { statePoliciesCollection } from "../repositories/statePolicies";
import { stateRegistrationPoolCollection } from "../repositories/stateRegistrationPool";
import { stateResourceCapacityCollection } from "../repositories/stateResourceCapacity";
import { subsidiesCollection } from "../repositories/subsidies";

const regionCollectionFactories = {
  statePartyOrg: statePartyOrgCollection,
  seats: seatsCollection,
  characterStateOrg: characterStateOrgCollection,
  characters: charactersCollection,
  corporateSectors: corporateSectorsCollection,
  demographicDefaults: demographicDefaultsCollection,
  electionVoteTallies: electionVoteTalliesCollection,
  elections: electionsCollection,
  enactedLaws: enactedLawsCollection,
  energyPlants: getEnergyPlantsCollection,
  executiveEndorsements: executiveEndorsementsCollection,
  extractionContracts: extractionContractsCollection,
  governorAddresses: governorAddressesCollection,
  governorEndorsements: governorEndorsementsCollection,
  governorExecutiveOrders: governorExecutiveOrdersCollection,
  governorLegislationQueue: governorLegislationQueueCollection,
  governorOfficeState: governorOfficeStateCollection,
  infraProjects: infraProjectsCollection,
  macroMetrics: macroMetricsCollection,
  nppInfluenceAttempts: nppInfluenceAttemptsCollection,
  politicalMetrics: politicalMetricsCollection,
  prospectingSurveys: prospectingSurveysCollection,
  recruitmentSlates: recruitmentSlatesCollection,
  regionDemographics: regionDemographicsCollection,
  regionalBudgets: regionalBudgetsCollection,
  slateCandidates: slateCandidatesCollection,
  stateApprovalHistory: stateApprovalHistoryCollection,
  stateBills: stateBillsCollection,
  stateBudgets: stateBudgetsCollection,
  stateDemographicTurnout: stateDemographicTurnoutCollection,
  stateDemographics: stateDemographicsCollection,
  statePartyCandidates: statePartyCandidatesCollection,
  statePolicies: statePoliciesCollection,
  stateRegistrationPool: stateRegistrationPoolCollection,
  stateResourceCapacity: stateResourceCapacityCollection,
  subsidies: subsidiesCollection,
};

/** Regional migrations select a typed handle from the supported region collections. */
export function regionScopedCollection<TSchema extends Document = Document>(
  db: CollectionSource,
  name: RegionCollectionName
): Collection<TSchema> {
  return regionCollectionFactories[name]<TSchema>(db);
}
