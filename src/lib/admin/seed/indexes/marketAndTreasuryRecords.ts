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
  {
    collection: "tradeEmbargoes",
    key: { targetCountry: 1, expiresTurn: 1 },
    options: { name: "tradeEmbargoes_target_expiry" },
  },
  // The corporation turn reads standing and still-active restrictions together.
  {
    collection: "foreignOperationsRestrictions",
    key: { expiresTurn: 1 },
    options: { name: "foreignOperationsRestrictions_expiry" },
  },
  // A company page reads the licence actions against that company in every host.
  {
    collection: "foreignOperationsRestrictions",
    key: { corporationId: 1 },
    options: { name: "foreignOperationsRestrictions_corporation" },
  },
  // Commodity quality refreshes upsert by commodity, and snapshot retention prunes by turn.
  {
    collection: "commodityQuality",
    key: { commodity: 1 },
    options: { name: "commodityQuality_commodity" },
  },
  {
    collection: "corporationCountryHistory",
    key: { turn: 1 },
    options: { name: "corporationCountryHistory_turn" },
  },
  // Budget seed refreshes upsert grants by programme and remove obsolete programmes.
  {
    collection: "formulaGrants",
    key: { programId: 1 },
    options: { name: "formulaGrants_programId" },
  },
  // Auction listings and closeout use different scopes for open auctions.
  {
    collection: "nationalizationAuctions",
    key: { status: 1, countryId: 1 },
    options: { name: "nationalizationAuctions_status_countryId" },
  },
  {
    collection: "nationalizationAuctions",
    key: { status: 1, closesAtTurn: 1 },
    options: { name: "nationalizationAuctions_status_closesAtTurn" },
  },
  {
    collection: "nationalizationAuctions",
    key: { corporationId: 1, status: 1 },
    options: { name: "nationalizationAuctions_corporationId_status" },
  },
  // Country notices, due actions and both company status lookups need pending rows.
  {
    collection: "pendingNationalizations",
    key: { countryId: 1, status: 1 },
    options: { name: "pendingNationalizations_countryId_status" },
  },
  {
    collection: "pendingNationalizations",
    key: { status: 1, noticeDeadlineTurn: 1 },
    options: { name: "pendingNationalizations_status_noticeDeadlineTurn" },
  },
  {
    collection: "pendingNationalizations",
    key: { targetCorporationId: 1, status: 1 },
    options: { name: "pendingNationalizations_targetCorporationId_status" },
  },
  {
    collection: "pendingNationalizations",
    key: { targetSectorId: 1, status: 1 },
    options: { name: "pendingNationalizations_targetSectorId_status" },
  },
  // Contribution calculations batch schemes by union; payments and recovery select funded work.
  {
    collection: "pensionSchemes",
    key: { unionId: 1 },
    options: { name: "pensionSchemes_unionId" },
  },
  {
    collection: "pensionSchemes",
    key: { liabilitiesAnchor: 1 },
    options: { name: "pensionSchemes_liabilitiesAnchor" },
  },
  {
    collection: "pensionSchemes",
    key: { "pendingInvestment.turn": 1 },
    options: { name: "pensionSchemes_pendingInvestmentTurn", sparse: true },
  },
  {
    collection: "pensionSchemes",
    key: { pendingInvestment: 1, assetsAnchor: 1 },
    options: { name: "pensionSchemes_pendingInvestment_assetsAnchor" },
  },
  // Keep the sentiment expiry index identical to the runtime installer.
  {
    collection: "sentimentPulses",
    key: { createdAt: 1 },
    options: { name: "ttl_createdAt", expireAfterSeconds: 86400 },
  },
  {
    collection: "strategicSectorDesignations",
    key: { countryId: 1, sectorType: 1 },
    options: { name: "strategicSectorDesignations_countryId_sectorType" },
  },
  {
    collection: "treasuryOperations",
    key: { activeOp: 1 },
    options: { name: "treasuryOperations_activeOp" },
  },
];

export async function seedMarketAndTreasuryRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of MARKET_AND_TREASURY_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
