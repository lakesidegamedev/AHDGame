import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const FEDERATION_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Public corporation settlement loads the archived sectors for one application.
  {
    collection: "federationArchivedRegionRows",
    key: { applicationId: 1, collection: 1 },
    options: { name: "federationArchivedRegionRows_application_collection", background: true },
  },
  // Payments select payable claims; relocation and headquarters decisions load claims by firm.
  {
    collection: "federationFacilityClaims",
    key: { applicationId: 1, status: 1 },
    options: { name: "federationFacilityClaims_application_status", background: true },
  },
  {
    collection: "federationFacilityClaims",
    key: { applicationId: 1, corporationId: 1 },
    options: { name: "federationFacilityClaims_application_corporation", background: true },
  },
  // Service turns discover applications by account kind, then load one application's accounts.
  {
    collection: "federationFiscalAccounts",
    key: { kind: 1, applicationId: 1 },
    options: { name: "federationFiscalAccounts_kind_application" },
  },
  {
    collection: "federationFiscalAccounts",
    key: { applicationId: 1, kind: 1, entityId: 1 },
    options: { name: "federationFiscalAccounts_application_kind_entity" },
  },
  // Proposal views load the latest revision, while turn sweeps read open proposals.
  {
    collection: "federationPoliticalProposals",
    key: { presetId: 1, sourceEntityId: 1, revision: -1 },
    options: { name: "federationPoliticalProposals_preset_source_revision" },
  },
  {
    collection: "federationPoliticalProposals",
    key: { presetId: 1, status: 1 },
    options: { name: "federationPoliticalProposals_preset_status" },
  },
  // Publication compares the complete prepared effect set before applying it.
  {
    collection: "federationPreparedEffects",
    key: { applicationId: 1 },
    options: { name: "federationPreparedEffects_applicationId", background: true },
  },
  // The turn loads settlement ballots; proposal views also match the exact revision and terms.
  {
    collection: "federationRatifications",
    key: { presetId: 1, settlementId: 1, revision: 1, sourceEntityId: 1, termsHash: 1 },
    options: { name: "federationRatifications_preset_settlement_revision_source_terms" },
  },
  // A source can publish only one applied settlement per preset.
  {
    collection: "federationSettlementApplications",
    key: { presetId: 1, sourceEntityId: 1 },
    options: {
      name: "federationSettlementApplications_preset_source_applied_unique",
      unique: true,
      background: true,
      partialFilterExpression: { status: "applied" },
    },
  },
  // Facility payments exclude settlements applied on or after the turn being processed.
  {
    collection: "federationSettlementApplications",
    key: { presetId: 1, appliedOnTurn: 1 },
    options: {
      name: "federationSettlementApplications_preset_appliedTurn",
      partialFilterExpression: { status: "applied" },
    },
  },
  // Receipt replay loads all states for one application; the runtime also guards by preset.
  {
    collection: "worldEntityStates",
    key: { applicationId: 1, presetId: 1 },
    options: { name: "worldEntityStates_applicationId_presetId" },
  },
];

export async function seedFederationRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of FEDERATION_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
