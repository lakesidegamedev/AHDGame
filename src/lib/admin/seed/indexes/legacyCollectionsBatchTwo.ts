import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { CABINET_ESTATES_INDEX_SPECS } from "./cabinetEstates";
import { ensureIndex } from "./helpers";

const LEGACY_COLLECTION_BATCH_TWO_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Pending deals on both sides and recovery of stranded accepted offers.
  {
    collection: "acquisitionOffers",
    key: { targetCorporationId: 1, status: 1, createdAt: -1 },
    options: { name: "acquisitionOffers_targetCorporationId_status_createdAt" },
  },
  {
    collection: "acquisitionOffers",
    key: { acquirerCorporationId: 1, status: 1, createdAt: -1 },
    options: { name: "acquisitionOffers_acquirerCorporationId_status_createdAt" },
  },
  {
    collection: "acquisitionOffers",
    key: { sellerCorporationId: 1, status: 1, createdAt: -1 },
    options: {
      name: "acquisitionOffers_sellerCorporationId_status_createdAt",
      partialFilterExpression: { sellerCorporationId: { $exists: true } },
    },
  },
  {
    collection: "acquisitionOffers",
    key: { status: 1, updatedAt: 1, resolvedAtTurn: 1 },
    options: { name: "acquisitionOffers_status_updatedAt_resolvedAtTurn" },
  },
  // Restore runtime installer names and cover supplier lists and the expiry sweep.
  {
    collection: "advertisingAgreements",
    key: { buyerCorpId: 1, supplierCorpId: 1, status: 1 },
    options: { name: "ad_agreement_parties_v1" },
  },
  {
    collection: "advertisingAgreements",
    key: { buyerCorpId: 1, status: 1, expiresAtTurn: 1 },
    options: { name: "ad_agreement_buyer_status_v1" },
  },
  {
    collection: "advertisingAgreements",
    key: { supplierCorpId: 1 },
    options: { name: "advertisingAgreements_supplierCorpId" },
  },
  {
    collection: "advertisingAgreements",
    key: { status: 1, expiresAtTurn: 1 },
    options: { name: "advertisingAgreements_status_expiresAtTurn" },
  },
  // The runtime installer guards corporation/turn upserts; turn reads also prune old rows.
  {
    collection: "advertisingSettlements",
    key: { corporationId: 1, turn: -1 },
    options: { name: "ad_settlement_corp_turn_v1", unique: true },
  },
  {
    collection: "advertisingSettlements",
    key: { turn: 1 },
    options: { name: "advertisingSettlements_turn" },
  },
  // Open flashpoints are ordered by closing turn and resolved when due.
  {
    collection: "alignmentCrises",
    key: { status: 1, closesTurn: 1 },
    options: { name: "alignmentCrises_status_closesTurn" },
  },
  // Organization history and pending or recent resolved influence plays.
  {
    collection: "alignmentPlays",
    key: { organizationId: 1, turn: -1 },
    options: { name: "alignmentPlays_organizationId_turn" },
  },
  {
    collection: "alignmentPlays",
    key: { resolvedTurn: -1 },
    options: { name: "alignmentPlays_resolvedTurn" },
  },
  // Restore the migration index for recent or unpaid failure events.
  {
    collection: "bankFailurePoliticalEvents",
    key: { paidTurn: 1 },
    options: { name: "paid_turn" },
  },
  // Funded guarantees are processed in opening order before testing remaining escrow.
  {
    collection: "bankGuarantees",
    key: { status: 1, openedTurn: 1, _id: 1, escrowBalance: 1 },
    options: { name: "bankGuarantees_status_openedTurn__id_escrowBalance" },
  },
  // Recovery resumes planning and admitted liquidity receipts.
  {
    collection: "bankLiquidityOperations",
    key: { status: 1 },
    options: { name: "bankLiquidityOperations_status" },
  },
  // Pending country declarations and recent resolved theater offensives.
  {
    collection: "battleDeclarations",
    key: { status: 1, declarerCountry: 1, theaterId: 1 },
    options: { name: "battleDeclarations_status_declarerCountry_theaterId" },
  },
  {
    collection: "battleDeclarations",
    key: { theaterId: 1, status: 1, declaredTurn: -1 },
    options: { name: "battleDeclarations_theaterId_status_declaredTurn" },
  },
  // Each country-feed branch has its own index, including multikey ally rosters.
  {
    collection: "battleReports",
    key: { declarerCountry: 1, turn: -1 },
    options: { name: "battleReports_declarerCountry_turn" },
  },
  {
    collection: "battleReports",
    key: { targetCountry: 1, turn: -1 },
    options: { name: "battleReports_targetCountry_turn" },
  },
  {
    collection: "battleReports",
    key: { attackers: 1, turn: -1 },
    options: { name: "battleReports_attackers_turn" },
  },
  {
    collection: "battleReports",
    key: { defenders: 1, turn: -1 },
    options: { name: "battleReports_defenders_turn" },
  },
  {
    collection: "battleReports",
    key: { theaterId: 1, turn: -1 },
    options: { name: "battleReports_theaterId_turn" },
  },
  { collection: "battleReports", key: { turn: -1 }, options: { name: "battleReports_turn" } },
  // Latest seated mandate reads and the unseated election scheduling scan.
  {
    collection: "bgFoundingAssemblyCounts",
    key: { countryId: 1, cycle: -1, seatedAtTurn: 1 },
    options: { name: "bgFoundingAssemblyCounts_countryId_cycle_seatedAtTurn" },
  },
  {
    collection: "bgFoundingAssemblyCounts",
    key: { seatedAtTurn: 1 },
    options: { name: "bgFoundingAssemblyCounts_seatedAtTurn" },
  },
  // Party peers reserve constituency filing slots within one election.
  {
    collection: "bgFoundingAssemblyFilingLocks",
    key: { electionId: 1, party: 1 },
    options: { name: "bgFoundingAssemblyFilingLocks_electionId_party" },
  },
  // Resolution consumes a pending wager by Discord account and game.
  {
    collection: "blackjackPendingWagers",
    key: { discordId: 1, gameId: 1, status: 1 },
    options: { name: "blackjackPendingWagers_discordId_gameId_status" },
  },
  // Active ballots are ranked by votes; nominee guards address withdrawal.
  {
    collection: "bundestagspraesidentNominations",
    key: { status: 1, votesFor: -1 },
    options: { name: "bundestagspraesidentNominations_status_votesFor" },
  },
  {
    collection: "bundestagspraesidentNominations",
    key: { nomineeId: 1, status: 1 },
    options: { name: "bundestagspraesidentNominations_nomineeId_status" },
  },
  ...CABINET_ESTATES_INDEX_SPECS,
  // Cabinet transition cleanup deletes settings for one country.
  {
    collection: "cabinetSettings",
    key: { countryId: 1 },
    options: { name: "cabinetSettings_countryId" },
  },
  // Commission lookups and corps reads use character identities.
  {
    collection: "characterGenerals",
    key: { characterId: 1 },
    options: { name: "characterGenerals_characterId" },
  },
  // Country-scoped identity lookups and the newest-first coalition directory.
  {
    collection: "coalitions",
    key: { countryId: 1, sequentialId: 1 },
    options: { name: "coalitions_countryId_sequentialId" },
  },
  {
    collection: "coalitions",
    key: { countryId: 1, createdAt: -1 },
    options: { name: "coalitions_countryId_createdAt" },
  },
  // Name propagation updates assignments belonging to one character.
  {
    collection: "committeeAssignments",
    key: { characterId: 1 },
    options: { name: "committeeAssignments_characterId" },
  },
  // Party history, incoming merges and both branches of proposal expiry.
  {
    collection: "committeeProposals",
    key: { partyId: 1, status: 1, createdAt: -1 },
    options: { name: "committeeProposals_partyId_status_createdAt" },
  },
  {
    collection: "committeeProposals",
    key: { "merge.targetPartyId": 1, status: 1, createdAt: -1 },
    options: { name: "committeeProposals_merge.targetPartyId_status_createdAt" },
  },
  {
    collection: "committeeProposals",
    key: { status: 1, expiresAtTurn: 1 },
    options: { name: "committeeProposals_status_expiresAtTurn" },
  },
  {
    collection: "committeeProposals",
    key: { status: 1, createdAt: 1 },
    options: { name: "committeeProposals_status_createdAt" },
  },
];

export async function seedLegacyCollectionBatchTwoIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of LEGACY_COLLECTION_BATCH_TWO_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
