import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const REGIONAL_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Flow recovery loads projections by plan; the runtime installer also guards one row per region.
  {
    collection: "demographicFlowProjections",
    key: { planId: 1, regionId: 1 },
    options: { name: "demographic_flow_plan_region_unique", unique: true },
  },
  // Country election preloads and ordered opening verification.
  {
    collection: "regionDemographics",
    key: { countryId: 1, _id: 1 },
    options: { name: "regionDemographics_countryId_id" },
  },
  // Referendum conversion loads all budgets owned by one country.
  {
    collection: "regionalBudgets",
    key: { countryId: 1 },
    options: { name: "regionalBudgets_countryId" },
  },
  // Country approval feeds and the state field branch of regional approval lookups.
  {
    collection: "stateApprovalHistory",
    key: { countryId: 1, stateId: 1 },
    options: { name: "stateApprovalHistory_countryId_stateId" },
  },
  // Contest standings also batch by state across countries.
  {
    collection: "stateApprovalHistory",
    key: { stateId: 1 },
    options: { name: "stateApprovalHistory_stateId" },
  },
  // Federal budget details and transit demand batch by stateId using the seeder's index.
  {
    collection: "stateBudgets",
    key: { stateId: 1 },
    options: { name: "stateId_1" },
  },
  // Fiscal-year and opening budget reports load one country's budgets.
  {
    collection: "stateBudgets",
    key: { countryId: 1 },
    options: { name: "stateBudgets_countryId" },
  },
  // Map demographics and the nationwide branch of primary resolution.
  {
    collection: "stateDemographics",
    key: { countryId: 1 },
    options: { name: "stateDemographics_countryId" },
  },
  // Party turnout counts and nationwide primary preloads.
  {
    collection: "stateDemographicTurnout",
    key: { countryId: 1 },
    options: { name: "stateDemographicTurnout_countryId" },
  },
  // Country registration maps and state registration lookups.
  {
    collection: "stateRegistrationPool",
    key: { countryId: 1, stateId: 1 },
    options: { name: "stateRegistrationPool_countryId_stateId" },
  },
  // Primary and presidential election preloads also batch by state without a country.
  {
    collection: "stateRegistrationPool",
    key: { stateId: 1 },
    options: { name: "stateRegistrationPool_stateId" },
  },
];

export async function seedRegionalRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of REGIONAL_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
