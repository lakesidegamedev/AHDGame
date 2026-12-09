import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const MARKET_AND_TREASURY_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // The invite list orders a corporation's pending invitations newest first.
  {
    collection: "corporationShareInvites",
    key: { corporationId: 1, status: 1, createdAt: -1 },
    options: { name: "corporationShareInvites_corporation_status_createdAt" },
  },
  // Energy briefing and turn effects load installations by country and portfolio.
  {
    collection: "energyPlants",
    key: { countryId: 1, positionId: 1 },
    options: { name: "energyPlants_country_position" },
  },
  // Infrastructure briefing and turn effects load projects by country and portfolio.
  {
    collection: "infraProjects",
    key: { countryId: 1, positionId: 1 },
    options: { name: "infraProjects_country_position" },
  },
  // The bank console reads current loans on both sides, newest first.
  {
    collection: "interbankLoans",
    key: { status: 1, lenderCorporationId: 1, originatedTurn: -1 },
    options: { name: "interbankLoans_status_lender_origination" },
  },
  {
    collection: "interbankLoans",
    key: { status: 1, borrowerCorporationId: 1, originatedTurn: -1 },
    options: { name: "interbankLoans_status_borrower_origination" },
  },
  // Recovery takes the next pending receipts in key order.
  {
    collection: "monetaryOperationCommands",
    key: { recoveryPending: 1, _id: 1 },
    options: {
      name: "monetary_commands_pending_recovery",
      partialFilterExpression: { recoveryPending: true },
    },
  },
  // The country register and a corporation's acquisitions are ordered newest first.
  {
    collection: "nationalizationLedger",
    key: { countryId: 1, turn: -1, createdAt: -1 },
    options: { name: "nationalizationLedger_country_turn_createdAt", background: true },
  },
  {
    collection: "nationalizationLedger",
    key: { nationalCorporationId: 1, kind: 1, turn: -1, createdAt: -1 },
    options: { name: "nationalizationLedger_corporation_kind_turn_createdAt", background: true },
  },
  // Compensation looks up sector and whole-corporation takings separately.
  {
    collection: "nationalizationLedger",
    key: { countryId: 1, sectorTypes: 1 },
    options: {
      name: "nationalizationLedger_country_sector_taking",
      background: true,
      partialFilterExpression: { kind: "nationalize_sector" },
    },
  },
  {
    collection: "nationalizationLedger",
    key: { countryId: 1, formerCorpName: 1 },
    options: {
      name: "nationalizationLedger_country_corporation_taking",
      background: true,
      partialFilterExpression: { kind: "nationalize_whole" },
    },
  },
  // Contribution settlement and public finance read funds by organization.
  {
    collection: "organizationFunds",
    key: { organizationId: 1 },
    options: { name: "organizationFunds_organizationId" },
  },
  // Party treasury pages list open requests newest first.
  {
    collection: "pendingTreasuryTransactions",
    key: { partyId: 1, countryId: 1, status: 1, proposedAt: -1 },
    options: { name: "pendingTreasuryTransactions_party_country_status_proposedAt" },
  },
  // Funds vote recovery visits the least recently checked open requests.
  {
    collection: "pendingTreasuryTransactions",
    key: { fundsVoteCheckedAt: 1, _id: 1 },
    options: {
      name: "pendingTreasuryTransactions_open_vote_recovery",
      partialFilterExpression: { status: "open", fundsVoteNeedsSettlement: true },
    },
  },
  // The turn selects due surveys and the public board orders active surveys by completion.
  {
    collection: "prospectingSurveys",
    key: { status: 1, completesTurn: 1 },
    options: { name: "prospectingSurveys_status_completesTurn" },
  },
  // The public board also limits resolved surveys to the most recent results.
  {
    collection: "prospectingSurveys",
    key: { status: 1, resolvedTurn: -1 },
    options: { name: "prospectingSurveys_status_resolvedTurn" },
  },
  // Match the runtime recovery installer and its bounded pending scan.
  {
    collection: "reservePoolTransferCommands",
    key: { recoveryPending: 1, _id: 1 },
    options: {
      name: "reserve_pool_pending_recovery",
      partialFilterExpression: { recoveryPending: true },
    },
  },
  // The turn loads active subsidies; policy records sort them within country and scope.
  {
    collection: "subsidies",
    key: {
      active: 1,
      countryId: 1,
      scope: 1,
      scopeType: 1,
      targetSectorType: 1,
      targetStrategyId: 1,
      createdAt: 1,
    },
    options: { name: "subsidies_active_country_scope_policy_order" },
  },
  // Supply guards check active embargoes in both directions between trading countries.
  {
    collection: "tradeEmbargoes",
    key: { sourceCountry: 1, targetCountry: 1, expiresTurn: 1 },
    options: { name: "tradeEmbargoes_source_target_expiry" },
  },
];

export async function seedMarketAndTreasuryRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of MARKET_AND_TREASURY_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
