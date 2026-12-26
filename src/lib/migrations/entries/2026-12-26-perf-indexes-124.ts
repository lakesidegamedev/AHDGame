import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";

export const PERF_INDEXES_124_PLANS: readonly IndexPlan[] = [
  {
    collection: "corporateSectors",
    keys: { countryId: 1, sectorType: 1 },
    options: { name: "corporateSectors_country_sectorType" },
  },
  {
    collection: "corporateSectors",
    keys: { sectorType: 1 },
    options: { name: "corporateSectors_sectorType" },
  },
  {
    collection: "corporateSectors",
    keys: { forSale: 1 },
    options: {
      name: "corporateSectors_forSale_partial",
      partialFilterExpression: { forSale: { $type: "object" } },
    },
  },
  {
    collection: "corporateSectors",
    keys: { stateId: 1, sectorType: 1 },
    options: {
      name: "corporateSectors_state_sectorType_queued",
      partialFilterExpression: { "buildQueue.0": { $exists: true } },
    },
  },
  {
    collection: "corporations",
    keys: { "shareholders.corporationId": 1 },
    options: { name: "corporations_shareholders_corporationId", sparse: true },
  },
  {
    collection: "corporations",
    keys: { countryId: 1, createdAt: -1 },
    options: { name: "corporations_country_createdAt" },
  },
  {
    collection: "electedOfficials",
    keys: { countryId: 1, officeType: 1, state: 1 },
    options: { name: "electedOfficials_country_officeType_state" },
  },
  {
    collection: "electedOfficials",
    keys: { state: 1, countryId: 1, officeType: 1 },
    options: { name: "electedOfficials_state_country_officeType" },
  },
  {
    collection: "elections",
    keys: { countryId: 1, status: 1, state: 1, electionType: 1 },
    options: { name: "elections_country_status_state_type" },
  },
  {
    collection: "elections",
    keys: { status: 1, endTime: 1 },
    options: { name: "elections_status_endTime" },
  },
  {
    collection: "elections",
    keys: { status: 1, startTime: 1 },
    options: { name: "elections_status_startTime" },
  },
  {
    collection: "stateBills",
    keys: { stateId: 1, status: 1 },
    options: { name: "stateBills_stateId_status" },
  },
  {
    collection: "crises",
    keys: { status: 1, regionIds: 1 },
    options: { name: "crises_status_regionIds" },
  },
  {
    collection: "crises",
    keys: { status: 1, startTurn: 1 },
    options: { name: "crises_status_startTurn" },
  },
  {
    collection: "corporationPrivatizationVotes",
    keys: { corporationId: 1, status: 1 },
    options: { name: "corporationPrivatizationVotes_corp_status" },
  },
];

export const migration: Migration = {
  id: "2026-12-26-perf-indexes-124",
  description:
    "Add the 15 state, sector, official, election, crisis, and privatization hot-read indexes on running worlds.",
  idempotent: true,
  execute: async (db, ctx) => createPlannedIndexes(db, ctx.dryRun, PERF_INDEXES_124_PLANS),
};
