import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const PARTY_AND_DIPLOMACY_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Alignment, diplomacy and treaty checks use the entity, country or organization key.
  {
    collection: "countryAlignments",
    key: { entityId: 1 },
    options: { name: "countryAlignments_entityId" },
  },
  {
    collection: "diplomaticActions",
    key: { countryId: 1 },
    options: { name: "diplomaticActions_countryId" },
  },
  {
    collection: "organizationPostures",
    key: { organizationId: 1 },
    options: { name: "organizationPostures_organizationId" },
  },
  {
    collection: "organizationPostures",
    key: { posture: 1 },
    options: { name: "organizationPostures_posture" },
  },
  {
    collection: "sphereMemberships",
    key: { entityId: 1 },
    options: { name: "sphereMemberships_entityId" },
  },
  // Caucus health and discipline batch relationships by chair and NPP.
  {
    collection: "nppRelationships",
    key: { characterId: 1, nppId: 1 },
    options: { name: "nppRelationships_characterId_nppId" },
  },
  {
    collection: "nationalPartyLeadership",
    key: { partyId: 1 },
    options: { name: "nationalPartyLeadership_partyId" },
  },
  {
    collection: "partyAgendas",
    key: { countryId: 1, partyId: 1, iterationId: 1, setAtTurn: -1 },
    options: { name: "partyAgendas_countryId_partyId_iterationId_setAtTurn" },
  },
  // Charter lists are ordered by creation; account and expiry work batch by status.
  {
    collection: "partyCharters",
    key: { createdAt: -1 },
    options: { name: "partyCharters_createdAt" },
  },
  {
    collection: "partyCharters",
    key: { countryId: 1, createdAt: -1 },
    options: { name: "partyCharters_countryId_createdAt" },
  },
  {
    collection: "partyCharters",
    key: { foundersCharacterIds: 1, createdAt: -1 },
    options: { name: "partyCharters_foundersCharacterIds_createdAt" },
  },
  {
    collection: "partyCharters",
    key: { status: 1, "signatures.characterId": 1 },
    options: { name: "partyCharters_status_signatureCharacterId" },
  },
  {
    collection: "partyCharters",
    key: { status: 1, expiresOnTurn: 1 },
    options: { name: "partyCharters_status_expiresOnTurn" },
  },
  {
    collection: "partyCharters",
    key: { status: 1, founderReplacementDeadlineTurn: 1 },
    options: { name: "partyCharters_status_founderReplacementDeadlineTurn" },
  },
  // Conference payoff resumes by source and reads currently effective country effects.
  {
    collection: "partyGroupFavorability",
    key: { sourceConferenceId: 1, groupId: 1 },
    options: { name: "partyGroupFavorability_sourceConferenceId_groupId" },
  },
  {
    collection: "partyGroupFavorability",
    key: { countryId: 1, expiresAtTurn: 1 },
    options: { name: "partyGroupFavorability_countryId_expiresAtTurn" },
  },
  {
    collection: "ukPartyConferences",
    key: { countryId: 1, status: 1, partyId: 1, conferenceYear: 1 },
    options: { name: "ukPartyConferences_countryId_status_partyId_conferenceYear" },
  },
  {
    collection: "ukPartyPlatforms",
    key: { countryId: 1 },
    options: { name: "ukPartyPlatforms_countryId" },
  },
];

export async function seedPartyAndDiplomacyRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of PARTY_AND_DIPLOMACY_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
