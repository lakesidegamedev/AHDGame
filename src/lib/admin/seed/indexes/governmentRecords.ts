import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const GOVERNMENT_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // The court docket serves decided and pending cases in different orders.
  {
    collection: "docketCases",
    key: { countryId: 1, status: 1, decidedAtTurn: -1 },
    options: { name: "docketCases_country_status_decidedTurn" },
  },
  {
    collection: "docketCases",
    key: { countryId: 1, status: 1, decisionYear: 1, title: 1 },
    options: { name: "docketCases_country_status_year_title" },
  },
  // The docket turn loads pending cases with hearings due.
  {
    collection: "docketCases",
    key: { countryId: 1, status: 1, hearingDueTurn: 1 },
    options: { name: "docketCases_country_status_hearingTurn" },
  },
  // Campaign counts and election preloads start from active endorsements.
  {
    collection: "executiveEndorsements",
    key: { isActive: 1, electionId: 1, candidateId: 1 },
    options: { name: "executiveEndorsements_active_election_candidate" },
  },
  // The executive office lists the holder's endorsements newest first.
  {
    collection: "executiveEndorsements",
    key: { countryId: 1, endorsedByCharacterId: 1, isActive: 1, createdAt: -1 },
    options: { name: "executiveEndorsements_country_endorser_active_createdAt" },
  },
  // The office and address cooldown both read the most recent address.
  {
    collection: "governorAddresses",
    key: { countryId: 1, stateId: 1, deliveredAtTurn: -1 },
    options: { name: "governorAddresses_country_state_deliveredTurn" },
  },
  // Bill voting preloads the current agenda effects by state.
  {
    collection: "governorAddresses",
    key: { stateId: 1, "agendaEffect.expiresAtTurn": 1 },
    options: { name: "governorAddresses_state_agendaExpiry" },
  },
  // The expiry sweep has separate approval and demographics branches.
  {
    collection: "governorAddresses",
    key: { "approvalEffect.expiresAtTurn": 1 },
    options: { name: "governorAddresses_approvalExpiry" },
  },
  {
    collection: "governorAddresses",
    key: { "demographicEffect.expiresAtTurn": 1 },
    options: { name: "governorAddresses_demographicExpiry" },
  },
  // Election loading and campaign counts use the active election roster.
  {
    collection: "governorEndorsements",
    key: { isActive: 1, electionId: 1, candidateId: 1 },
    options: { name: "governorEndorsements_active_election_candidate" },
  },
  // The governor's office lists the holder's current endorsements.
  {
    collection: "governorEndorsements",
    key: { countryId: 1, stateId: 1, endorsedByCharacterId: 1, isActive: 1 },
    options: { name: "governorEndorsements_country_state_endorser_active" },
  },
  // The turn reads active orders; regional offices list orders by status and issuing turn.
  {
    collection: "governorExecutiveOrders",
    key: { status: 1, countryId: 1, stateId: 1, issuedAtTurn: -1 },
    options: { name: "governorExecutiveOrders_status_country_state_issuedTurn" },
  },
  // National executive acts show the latest orders across statuses.
  {
    collection: "governorExecutiveOrders",
    key: { countryId: 1, stateId: 1, createdAt: -1 },
    options: { name: "governorExecutiveOrders_country_state_createdAt" },
  },
  // The turn consumes due queue entries and offices look up pending entries by region.
  {
    collection: "governorLegislationQueue",
    key: { status: 1, queuedAtTurn: 1 },
    options: { name: "governorLegislationQueue_status_queuedTurn" },
  },
  {
    collection: "governorLegislationQueue",
    key: { status: 1, countryId: 1, stateId: 1 },
    options: { name: "governorLegislationQueue_status_country_state" },
  },
  // Office pages and devolution reads address rows by country and state.
  {
    collection: "governorOfficeState",
    key: { countryId: 1, stateId: 1 },
    options: { name: "governorOfficeState_countryId_stateId" },
  },
  // Governance competition compares seat history by chamber in turn order.
  {
    collection: "parliamentSeatsHistory",
    key: { countryId: 1, officeType: 1, turn: 1 },
    options: { name: "parliamentSeatsHistory_country_office_turn" },
  },
  // Singleplayer statistics read a bounded window of the latest seat records.
  {
    collection: "parliamentSeatsHistory",
    key: { turn: -1 },
    options: { name: "parliamentSeatsHistory_turn" },
  },
  // National and regional discussion feeds page newest first within their scopes.
  {
    collection: "partyDiscussionPosts",
    key: { countryId: 1, partyId: 1, createdAt: -1 },
    options: {
      name: "partyDiscussionPosts_national_createdAt",
      partialFilterExpression: { scope: "national" },
    },
  },
  {
    collection: "partyDiscussionPosts",
    key: { countryId: 1, partyId: 1, regionId: 1, createdAt: -1 },
    options: {
      name: "partyDiscussionPosts_regional_createdAt",
      partialFilterExpression: { scope: "state" },
    },
  },
  // Executive hubs and confidence handlers load active votes by country and office.
  {
    collection: "pmAppointmentVotes",
    key: { status: 1, countryId: 1, office: 1 },
    options: { name: "pmAppointmentVotes_status_country_office" },
  },
];

export async function seedGovernmentRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of GOVERNMENT_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
