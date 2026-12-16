import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const CONFLICT_AND_DEFENCE_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Match the runtime repair index. Recovery uses resolution and transfers use region.
  {
    collection: "conflictCapacityObligations",
    key: { status: 1, createdTurn: 1 },
    options: { name: "capacity_status_turn" },
  },
  {
    collection: "conflictCapacityObligations",
    key: { resolutionId: 1, conflictKey: 1 },
    options: { name: "conflictCapacityObligations_resolutionId_conflictKey" },
  },
  {
    collection: "conflictCapacityObligations",
    key: { regionId: 1, status: 1 },
    options: { name: "conflictCapacityObligations_regionId_status" },
  },
  // Country and supplier dashboards order awards; sector checks look for current work.
  {
    collection: "defenceContracts",
    key: { countryId: 1, status: 1, awardedTurn: -1 },
    options: { name: "defenceContracts_countryId_status_awardedTurn" },
  },
  {
    collection: "defenceContracts",
    key: { corporationId: 1, awardedTurn: -1 },
    options: { name: "defenceContracts_corporationId_awardedTurn" },
  },
  {
    collection: "defenceContracts",
    key: { sectorId: 1, status: 1 },
    options: { name: "defenceContracts_sectorId_status" },
  },
  {
    collection: "defenceContracts",
    key: { status: 1, boardOfferId: 1 },
    options: { name: "defenceContracts_status_boardOfferId" },
  },
  // Country lookups and batch turn loaders use countryId on the military rosters.
  {
    collection: "militaryCommands",
    key: { countryId: 1 },
    options: { name: "militaryCommands_countryId" },
  },
  {
    collection: "militaryFormations",
    key: { countryId: 1 },
    options: { name: "militaryFormations_countryId" },
  },
  {
    collection: "nationalArsenal",
    key: { countryId: 1 },
    options: { name: "nationalArsenal_countryId" },
  },
  {
    collection: "nationalDoctrine",
    key: { countryId: 1 },
    options: { name: "nationalDoctrine_countryId" },
  },
  {
    collection: "nationalManpower",
    key: { countryId: 1 },
    options: { name: "nationalManpower_countryId" },
  },
  {
    collection: "theaterState",
    key: { countryId: 1 },
    options: { name: "theaterState_countryId" },
  },
  // The conflict page orders accepted offers; country inboxes use both sides of the offer.
  {
    collection: "peaceOffers",
    key: { conflictId: 1, status: 1, resolvedTurn: 1 },
    options: { name: "peaceOffers_conflictId_status_resolvedTurn" },
  },
  {
    collection: "peaceOffers",
    key: { fromCountry: 1, conflictId: 1, offeredTurn: -1 },
    options: { name: "peaceOffers_fromCountry_conflictId_offeredTurn" },
  },
  {
    collection: "peaceOffers",
    key: { toCountry: 1, conflictId: 1, offeredTurn: -1 },
    options: { name: "peaceOffers_toCountry_conflictId_offeredTurn" },
  },
  {
    collection: "peaceOffers",
    key: { fromCountry: 1, status: 1, expiresTurn: 1 },
    options: { name: "peaceOffers_fromCountry_status_expiresTurn" },
  },
];

export async function seedConflictAndDefenceRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of CONFLICT_AND_DEFENCE_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
