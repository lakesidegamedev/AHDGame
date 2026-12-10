import type { CreateIndexesOptions, IndexSpecification } from "mongodb";
import { BOUNDED_NPC_CANDIDATE_GUARDS } from "./boundedNpcCandidates";
import { JAPAN_SHUGIIN_FILING_INDEXES } from "@/lib/countries/jp/elections/shugiinFilingIndexes";

/**
 * THE write-guard index specs. One definition, two consumers:
 * `seedWriteGuardIndexes` at bootstrap and the on-demand
 * `/api/admin/migrations/create-indexes` route.
 *
 * Splitting the specs lets a rename or tightened `partialFilterExpression`
 * land in one path but not the other, splitting bootstrap-seeded environments
 * from route-repaired ones with failures far from the edit.
 *
 * Ordering is preserved from the original seeder so bootstrap logs read the
 * same. Each entry is `[collection, keys, options]`.
 */
export type IndexSpecTuple = [string, IndexSpecification, CreateIndexesOptions];

/** Election-entry and endorsement guards. */
export const ELECTION_WRITE_GUARD_INDEXES: IndexSpecTuple[] = [
  ...BOUNDED_NPC_CANDIDATE_GUARDS,
  ...JAPAN_SHUGIIN_FILING_INDEXES,
  [
    "manifestos",
    { countryId: 1, electionId: 1, party: 1 },
    { name: "unique_manifesto_per_party_election", unique: true },
  ],
  [
    "statePartyCandidates",
    { stateId: 1, partyId: 1, characterId: 1 },
    {
      name: "unique_active_state_party_candidate_per_member",
      unique: true,
      partialFilterExpression: {
        status: "active",
        stateId: { $exists: true },
        partyId: { $exists: true },
      },
    },
  ],
  [
    "nationalPartyCandidates",
    { partyId: 1, characterId: 1 },
    {
      name: "unique_active_national_party_candidate_per_member",
      unique: true,
      partialFilterExpression: { status: "active", partyId: { $exists: true } },
    },
  ],
  [
    "nationalCommitteeCandidates",
    { partyId: 1, characterId: 1 },
    {
      name: "unique_active_national_committee_candidate_per_member",
      unique: true,
      partialFilterExpression: { status: "active", partyId: { $exists: true } },
    },
  ],
  [
    "playerEndorsements",
    { characterId: 1, electionId: 1 },
    {
      name: "unique_active_player_endorsement_per_election",
      unique: true,
      partialFilterExpression: { isActive: true },
    },
  ],
  [
    "nationalPartyElections",
    { countryId: 1, partyId: 1, position: 1 },
    {
      name: "unique_voting_national_party_election_per_seat",
      unique: true,
      partialFilterExpression: { status: "voting" },
    },
  ],
  [
    "nationalCommitteeElections",
    { countryId: 1, partyId: 1 },
    {
      name: "unique_voting_national_committee_election_per_party",
      unique: true,
      partialFilterExpression: { status: "voting" },
    },
  ],
  [
    "statePartyElections",
    { countryId: 1, stateId: 1, partyId: 1, position: 1 },
    {
      name: "unique_voting_state_party_election_per_seat",
      unique: true,
      partialFilterExpression: { status: "voting" },
    },
  ],
];

/** Governance ballot, cabinet and corporate-vote guards. */
export const GOVERNANCE_WRITE_GUARD_INDEXES: IndexSpecTuple[] = [
  ["ukBudgets", { fiscalYear: 1 }, { name: "unique_uk_budget_per_fiscal_year", unique: true }],
  ["annualBudgets", { billId: 1 }, { name: "unique_annual_budget_vote", unique: true }],
  [
    "annualBudgets",
    { worldId: 1, countryId: 1, status: 1, fiscalYear: -1 },
    { name: "annual_budget_by_country_year" },
  ],
  [
    "partyCharters",
    { countryId: 1, proposedName: 1 },
    {
      name: "unique_active_charter_name_per_country",
      unique: true,
      collation: { locale: "en", strength: 2, normalization: true },
      partialFilterExpression: {
        status: { $in: ["draft", "pending-signatures", "founder-replacement"] },
      },
    },
  ],
  [
    "partyCharters",
    { countryId: 1, proposedAbbr: 1 },
    {
      name: "unique_active_charter_abbr_per_country",
      unique: true,
      collation: { locale: "en", strength: 2, normalization: true },
      partialFilterExpression: {
        status: { $in: ["draft", "pending-signatures", "founder-replacement"] },
      },
    },
  ],
  [
    "nationalPartyVotes",
    { electionId: 1, voterId: 1 },
    { name: "unique_national_party_vote_per_voter", unique: true },
  ],
  [
    "statePartyVotes",
    { electionId: 1, voterId: 1 },
    { name: "unique_state_party_vote_per_voter", unique: true },
  ],
  [
    "nationalCommitteeVotes",
    { electionId: 1, voterId: 1 },
    { name: "unique_national_committee_vote_per_voter", unique: true },
  ],
  [
    "shareOffers",
    { listingId: 1, buyerCharacterId: 1 },
    {
      name: "unique_pending_share_offer_per_buyer_listing",
      unique: true,
      partialFilterExpression: { status: "pending" },
    },
  ],
  [
    "cabinetNominations",
    { countryId: 1, positionId: 1 },
    {
      name: "unique_active_cabinet_nomination_per_position",
      unique: true,
      partialFilterExpression: { status: "active" },
    },
  ],
  [
    "speakerLeadershipBallots",
    { voterCharacterId: 1 },
    { name: "unique_speaker_ballot_per_voter", unique: true },
  ],
  [
    "houseLeadershipBallots",
    { role: 1, voterCharacterId: 1 },
    { name: "unique_house_leadership_ballot_per_voter", unique: true },
  ],
  [
    "senateLeadershipBallots",
    { role: 1, voterCharacterId: 1 },
    { name: "unique_senate_leadership_ballot_per_voter", unique: true },
  ],
  [
    "corporationCeoVotes",
    { corporationId: 1, voterCharacterId: 1 },
    { name: "unique_corporation_ceo_vote_per_shareholder", unique: true },
  ],
  // Mirrored from the ratification-ballot migration. This is the exact upsert
  // identity, so fresh reset worlds need the same race guard as migrated worlds.
  [
    "bargainingRatificationBallots",
    { campaignId: 1, offerRevision: 1, voterCharacterId: 1 },
    { name: "unique_ratification_ballot_per_organizer", unique: true, background: true },
  ],
  // Race guard against duplicate open privatization votes per corp. The
  // vote-open code checks for an existing open vote, but two concurrent opens
  // can both pass the check before either inserts; this partial unique index
  // is the only race-free guard.
  [
    "corporationPrivatizationVotes",
    { corporationId: 1 },
    {
      name: "uniq_open_vote_per_corp",
      unique: true,
      partialFilterExpression: { status: "open" },
    },
  ],
  // Same race guard for the generic corporationVotes collection.
  [
    "corporationVotes",
    { corporationId: 1 },
    {
      name: "uniq_open_vote_per_corp",
      unique: true,
      partialFilterExpression: { status: "open" },
    },
  ],
  // One-party-state regime invariant: at most one party per country may carry
  // regimeStatus "ruling". The admin regime-status endpoint does a
  // demote-then-promote sequence outside a transaction; this partial unique
  // index is the race-free guard that prevents a concurrent promote from
  // landing two ruling parties in the same country.
  [
    "politicalParties",
    { countryId: 1, regimeStatus: 1 },
    {
      name: "uniq_ruling_party_per_country",
      unique: true,
      partialFilterExpression: { regimeStatus: "ruling" },
    },
  ],
];

/** Every write-guard index, in bootstrap order. */
export const ALL_WRITE_GUARD_INDEXES: IndexSpecTuple[] = [
  ...ELECTION_WRITE_GUARD_INDEXES,
  ...GOVERNANCE_WRITE_GUARD_INDEXES,
];
