import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const RESET_FINANCE_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  {
    collection: "annualBudgets",
    key: { worldId: 1, countryId: 1, status: 1, fiscalYear: -1 },
    options: { name: "annual_budget_by_country_year" },
  },
  // Opening validation reloads the board for each seeded country.
  {
    collection: "resetCabinetActionStates",
    key: { countryId: 1 },
    options: { name: "resetCabinetActionStates_countryId" },
  },
  // Cash settlement batches by country and world; action funding reads one seat in id order.
  {
    collection: "resetDepartmentAccounts",
    key: { countryId: 1, worldId: 1, controllingSeatId: 1, _id: 1 },
    options: { name: "resetDepartmentAccounts_country_world_seat_id" },
  },
  {
    collection: "resetDepartmentContinuity",
    key: { countryId: 1, worldId: 1 },
    options: { name: "resetDepartmentContinuity_country_world" },
  },
  {
    collection: "resetDepartmentOpeningBoards",
    key: { countryId: 1 },
    options: { name: "resetDepartmentOpeningBoards_countryId" },
  },
  // Board validation loads countries; migration policy selects national boards in this world.
  {
    collection: "resetLawOpeningBoards",
    key: { countryId: 1, worldId: 1, scope: 1 },
    options: { name: "resetLawOpeningBoards_country_world_scope" },
  },
  // Regional budgeting loads scoped laws, while delivery needs all laws effective by the turn.
  {
    collection: "resetLawPrograms",
    key: { worldId: 1, scope: 1, country: 1, regionId: 1, effectiveTurn: 1 },
    options: { name: "resetLawPrograms_world_scope_country_region_effectiveTurn" },
  },
  {
    collection: "resetLawPrograms",
    key: { country: 1, worldId: 1, effectiveTurn: 1 },
    options: { name: "resetLawPrograms_country_world_effectiveTurn" },
  },
  // Cash settlement and regional budgeting load their current-world rosters by country.
  {
    collection: "resetNationalTreasuries",
    key: { countryId: 1, worldId: 1 },
    options: { name: "resetNationalTreasuries_country_world" },
  },
  {
    collection: "resetRegionalOpeningBoards",
    key: { countryId: 1, worldId: 1 },
    options: { name: "resetRegionalOpeningBoards_country_world" },
  },
];

export async function seedResetFinanceRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of RESET_FINANCE_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
