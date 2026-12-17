import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

// Bootstrap must restore these query paths even when migration markers survive reset.
const LEGACY_COLLECTION_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // Corporation portfolio charts read one corporation in descending turn order.
  {
    collection: "corporationPortfolioHistory",
    key: { corporationId: 1, turn: -1 },
    options: { name: "corporationPortfolioHistory_corporation_turn" },
  },
  {
    collection: "corporationPortfolioHistory",
    key: { turn: 1 },
    options: { name: "corporationPortfolioHistory_turn" },
  },
  // Trade tapes, market charts and each branch of the holder-history query.
  {
    collection: "shareTradeHistory",
    key: { turn: 1, kind: 1 },
    options: { name: "shareTradeHistory_turn_kind", background: true },
  },
  {
    collection: "shareTradeHistory",
    key: { corporationId: 1, createdAt: -1 },
    options: { name: "shareTradeHistory_corporation_createdAt" },
  },
  {
    collection: "shareTradeHistory",
    key: { corporationId: 1, turn: 1 },
    options: { name: "shareTradeHistory_corporation_turn" },
  },
  {
    collection: "shareTradeHistory",
    key: { createdAt: -1 },
    options: { name: "shareTradeHistory_createdAt" },
  },
  {
    collection: "shareTradeHistory",
    key: { "from.characterId": 1, turn: 1 },
    options: { name: "shareTradeHistory_from_character" },
  },
  {
    collection: "shareTradeHistory",
    key: { "from.imperialCharacterId": 1, turn: 1 },
    options: { name: "shareTradeHistory_from_imperial", sparse: true },
  },
  {
    collection: "shareTradeHistory",
    key: { "to.characterId": 1, turn: 1 },
    options: { name: "shareTradeHistory_to_character" },
  },
  {
    collection: "shareTradeHistory",
    key: { "to.imperialCharacterId": 1, turn: 1 },
    options: { name: "shareTradeHistory_to_imperial", sparse: true },
  },
  // Counterparty reads and unresolved assessment claims; turn expiry is indexed separately.
  {
    collection: "supplyAgreements",
    key: { supplierCorpId: 1, status: 1 },
    options: { name: "supplyAgreements_supplier_status" },
  },
  {
    collection: "supplyAgreements",
    key: { buyerCorpId: 1, status: 1 },
    options: { name: "supplyAgreements_buyer_status" },
  },
  {
    collection: "supplyAgreements",
    key: { "transferPricingPendingAssessment.liableCorpId": 1 },
    options: { name: "supplyAgreements_assessment_liableCorp" },
  },
  // Retention scans by turn; regional transfers filter country and state.
  {
    collection: "partyPoliticalStrengthLedger",
    key: { turn: 1 },
    options: { name: "partyPoliticalStrengthLedger_turn" },
  },
  {
    collection: "partyPoliticalStrengthLedger",
    key: { countryId: 1, stateId: 1, partyId: 1 },
    options: { name: "partyPoliticalStrengthLedger_countryId_stateId_partyId" },
  },
  // The influence limit counts one character's attempts in the current turn.
  {
    collection: "nppInfluenceAttempts",
    key: { characterId: 1, turn: 1 },
    options: { name: "nppInfluenceAttempts_characterId_turn" },
  },
  // Candle charts read an exchange within a turn range.
  {
    collection: "marketIndexIntraday",
    key: { exchange: 1, turn: 1 },
    options: { name: "marketIndexIntraday_exchange_turn", background: true },
  },
  // Public board ordering, optional commodity filter and publisher slots.
  {
    collection: "supplyListings",
    key: { commodity: 1, updatedAt: -1, _id: 1, expiresAtTurn: 1 },
    options: { name: "supply_listing_commodity" },
  },
  {
    collection: "supplyListings",
    key: { updatedAt: -1, _id: 1, expiresAtTurn: 1 },
    options: { name: "supply_listing_board" },
  },
  {
    collection: "supplyListings",
    key: { corporationId: 1, expiresAtTurn: 1 },
    options: { name: "supply_listing_publisher" },
  },
  // Open-campaign guards, union/employer lists and turn resolution queues.
  {
    collection: "bargainingCampaigns",
    key: { unionId: 1, employerCorporationId: 1 },
    options: {
      name: "unique_open_bargaining_campaign_per_union_employer",
      unique: true,
      partialFilterExpression: { status: { $in: ["negotiating", "dispute"] } },
      background: true,
    },
  },
  {
    collection: "bargainingCampaigns",
    key: { unionId: 1, status: 1, updatedAt: -1 },
    options: { name: "bargaining_campaigns_union_status", background: true },
  },
  {
    collection: "bargainingCampaigns",
    key: { employerCorporationId: 1, status: 1, updatedAt: -1 },
    options: { name: "bargaining_campaigns_employer_status", background: true },
  },
  {
    collection: "bargainingCampaigns",
    key: { status: 1, escalationLevel: 1 },
    options: { name: "bargaining_campaigns_industrial_action", background: true },
  },
  {
    collection: "bargainingCampaigns",
    key: { status: 1, "mediation.status": 1, "mediation.expiresAtTurn": 1 },
    options: { name: "bargaining_campaigns_mediation_expiry", background: true },
  },
  {
    collection: "bargainingCampaigns",
    key: { status: 1, endedAtTurn: 1 },
    options: { name: "bargaining_campaigns_recent_outcomes", background: true },
  },
  {
    collection: "bargainingCampaigns",
    key: { "ratification.status": 1, "ratification.closesAtTurn": 1 },
    options: { name: "bargaining_campaigns_ratification_due", background: true },
  },
  // Currency history and the latest world-wide monetary snapshot.
  {
    collection: "moneySupplySnapshots",
    key: { currencyCode: 1, turn: -1 },
    options: { name: "currencyCode_1_turn_-1", background: true },
  },
  {
    collection: "moneySupplySnapshots",
    key: { turn: -1 },
    options: { name: "moneySupplySnapshots_turn" },
  },
  // Campaign uniqueness, scoped agreement lists and the active expiry sweep.
  {
    collection: "collectiveAgreements",
    key: { campaignId: 1 },
    options: { name: "unique_collective_agreement_per_campaign", unique: true, background: true },
  },
  {
    collection: "collectiveAgreements",
    key: { unionId: 1, status: 1, expiresAtTurn: 1 },
    options: { name: "collective_agreements_union_active", background: true },
  },
  {
    collection: "collectiveAgreements",
    key: { employerCorporationId: 1, status: 1, expiresAtTurn: 1 },
    options: { name: "collective_agreements_employer_active", background: true },
  },
  {
    collection: "collectiveAgreements",
    key: { sectorIds: 1, status: 1, expiresAtTurn: 1 },
    options: { name: "collective_agreements_sector_active", background: true },
  },
  {
    collection: "collectiveAgreements",
    key: { status: 1, expiresAtTurn: 1 },
    options: { name: "collectiveAgreements_status_expiresAtTurn" },
  },
  // Commodity history/upserts and the previous-turn read or retention sweep.
  {
    collection: "commodityFlows",
    key: { commodity: 1, turn: -1 },
    options: { name: "commodity_1_turn_-1" },
  },
  { collection: "commodityFlows", key: { turn: -1 }, options: { name: "commodityFlows_turn" } },
  // Sourcing history/upserts and retention by turn.
  {
    collection: "commoditySourcingFlows",
    key: { commodity: 1, turn: -1 },
    options: { name: "commodity_1_turn_-1" },
  },
  {
    collection: "commoditySourcingFlows",
    key: { turn: -1 },
    options: { name: "commoditySourcingFlows_turn" },
  },
  // Forex transaction windows and both sides of currency/player filters.
  {
    collection: "tradeHistory",
    key: { turn: -1, createdAt: -1 },
    options: { name: "tradeHistory_turn_createdAt" },
  },
  {
    collection: "tradeHistory",
    key: { fromCurrency: 1, turn: -1, createdAt: -1 },
    options: { name: "tradeHistory_fromCurrency_turn_createdAt" },
  },
  {
    collection: "tradeHistory",
    key: { toCurrency: 1, turn: -1, createdAt: -1 },
    options: { name: "tradeHistory_toCurrency_turn_createdAt" },
  },
  {
    collection: "tradeHistory",
    key: { buyerCharacterId: 1, turn: -1, createdAt: -1 },
    options: { name: "tradeHistory_buyerCharacterId_turn_createdAt" },
  },
  {
    collection: "tradeHistory",
    key: { sellerCharacterId: 1, turn: -1, createdAt: -1 },
    options: { name: "tradeHistory_sellerCharacterId_turn_createdAt" },
  },
  // Character history, country interest totals and recent draw/garnishment checks.
  {
    collection: "locLedger",
    key: { characterId: 1, createdAt: -1 },
    options: { name: "locLedger_characterId_createdAt" },
  },
  {
    collection: "locLedger",
    key: { countryId: 1, type: 1, currencyCode: 1 },
    options: { name: "locLedger_countryId_type_currencyCode" },
  },
  // Character history, country interest totals and rolling savings flows.
  {
    collection: "savingsLedger",
    key: { characterId: 1, createdAt: -1 },
    options: { name: "savingsLedger_characterId_createdAt" },
  },
  {
    collection: "savingsLedger",
    key: { countryId: 1, type: 1, currencyCode: 1 },
    options: { name: "savingsLedger_countryId_type_currencyCode" },
  },
  // Character history, country interest totals and recent draw/garnishment checks.
  {
    collection: "locLedger",
    key: { characterId: 1, type: 1, turn: 1 },
    options: { name: "locLedger_characterId_type_turn" },
  },
  // Character history, country interest totals and rolling savings flows.
  {
    collection: "savingsLedger",
    key: { type: 1, turn: 1 },
    options: { name: "savingsLedger_type_turn" },
  },
  { collection: "savingsLedger", key: { turn: 1 }, options: { name: "savingsLedger_turn" } },
  // Scope/state and law-type lookups keep the names used by budget seeders.
  {
    collection: "enactedLaws",
    key: { scope: 1, stateId: 1 },
    options: { name: "scope_1_stateId_1" },
  },
  {
    collection: "enactedLaws",
    key: { legislationTypeId: 1 },
    options: { name: "legislationTypeId_1" },
  },
  {
    collection: "enactedLaws",
    key: { countryId: 1, scope: 1, repealedAt: 1 },
    options: { name: "enactedLaws_countryId_scope_repealedAt" },
  },
  // Strategy deadlines, prior election debates and both participant-history branches.
  {
    collection: "debateSessions",
    key: { status: 1, deadlineRealtimeMs: 1 },
    options: { name: "debateSessions_status_deadlineRealtimeMs" },
  },
  {
    collection: "debateSessions",
    key: { electionId: 1, status: 1 },
    options: { name: "debateSessions_electionId_status" },
  },
  {
    collection: "debateSessions",
    key: { "challenger.characterId": 1, status: 1, resolvedAt: -1 },
    options: { name: "debateSessions_challenger.characterId_status_resolvedAt" },
  },
  {
    collection: "debateSessions",
    key: { "opponent.characterId": 1, status: 1, resolvedAt: -1 },
    options: { name: "debateSessions_opponent.characterId_status_resolvedAt" },
  },
  // Pending flow recovery uses the same index as flowJournal.
  {
    collection: "demographicFlowReceipts",
    key: { worldEpochId: 1, status: 1, turn: 1 },
    options: { name: "demographic_flow_pending_epoch_turn" },
  },
  // Country event feeds and chronological leader-change timelines.
  {
    collection: "countryHistory",
    key: { countryId: 1, turn: -1, timestamp: -1 },
    options: { name: "countryHistory_countryId_turn_timestamp" },
  },
  {
    collection: "countryHistory",
    key: { countryId: 1, eventType: 1, turn: 1, timestamp: 1 },
    options: { name: "countryHistory_countryId_eventType_turn_timestamp" },
  },
  // Positive-pressure decay and country/party reference transfers.
  {
    collection: "partyStrengthPressure",
    key: { value: 1 },
    options: { name: "partyStrengthPressure_value" },
  },
  {
    collection: "partyStrengthPressure",
    key: { countryId: 1, partyId: 1 },
    options: { name: "partyStrengthPressure_countryId_partyId" },
  },
  // Target votes, regional transfers and the issuing party's defiance history.
  {
    collection: "billWhips",
    key: { targetType: 1, targetId: 1, chamber: 1 },
    options: { name: "billWhips_targetType_targetId_chamber" },
  },
  {
    collection: "billWhips",
    key: { countryId: 1, stateId: 1, partyId: 1 },
    options: { name: "billWhips_countryId_stateId_partyId" },
  },
  {
    collection: "billWhips",
    key: { issuedBy: 1, countryId: 1, partyId: 1, createdAt: -1 },
    options: { name: "billWhips_issuedBy_countryId_partyId_createdAt" },
  },
  // PACs and interest groups: one source key per group, contributor totals, and public ledger.
  {
    collection: "politicalGroups",
    key: { sourceKey: 1 },
    options: { name: "politicalGroups_sourceKey", unique: true },
  },
  {
    collection: "politicalGroups",
    key: { countryId: 1, kind: 1 },
    options: { name: "politicalGroups_countryId_kind" },
  },
  {
    collection: "politicalGroupContributions",
    key: { groupId: 1, contributorKind: 1, contributorId: 1 },
    options: { name: "politicalGroupContributions_group_contributor", unique: true },
  },
  {
    collection: "politicalGroupContributions",
    key: { groupId: 1, totalContributed: -1 },
    options: { name: "politicalGroupContributions_group_total" },
  },
  {
    collection: "politicalGroupContributions",
    key: { contributorKind: 1, contributorId: 1 },
    options: { name: "politicalGroupContributions_contributor" },
  },
  {
    collection: "politicalGroupMemberships",
    key: { characterId: 1 },
    options: { name: "politicalGroupMemberships_characterId", unique: true },
  },
  {
    collection: "politicalGroupMemberships",
    key: { groupId: 1, joinedAt: 1 },
    options: { name: "politicalGroupMemberships_group_joinedAt" },
  },
  {
    collection: "politicalGroupLedger",
    key: { groupId: 1, createdAt: -1 },
    options: { name: "politicalGroupLedger_group_createdAt" },
  },
  {
    collection: "politicalGroupLedger",
    key: { groupId: 1, turn: 1 },
    options: { name: "politicalGroupLedger_group_turn" },
  },
  {
    collection: "politicalGroupLedger",
    key: { idempotencyKey: 1 },
    options: { name: "politicalGroupLedger_idempotencyKey", unique: true, sparse: true },
  },
  {
    collection: "politicalGroupLedger",
    key: { billId: 1 },
    options: { name: "politicalGroupLedger_billId", sparse: true },
  },
  {
    collection: "politicalGroupLedger",
    key: { electionId: 1 },
    options: { name: "politicalGroupLedger_electionId", sparse: true },
  },
  {
    collection: "politicalGroupHeadVotes",
    key: { groupId: 1, voterKind: 1, voterId: 1 },
    options: { name: "politicalGroupHeadVotes_group_voter", unique: true },
  },
  {
    collection: "politicalGroupHeadVotes",
    key: { groupId: 1, candidateCharacterId: 1 },
    options: { name: "politicalGroupHeadVotes_group_candidate" },
  },
  {
    collection: "politicalCorporationTargets",
    key: { corporationId: 1 },
    options: { name: "politicalCorporationTargets_corporationId", unique: true },
  },
  {
    collection: "politicalCorporationTargets",
    key: { groupId: 1 },
    options: { name: "politicalCorporationTargets_groupId" },
  },
  {
    collection: "politicalGroupRelationships",
    key: { groupId: 1, targetKind: 1, targetId: 1 },
    options: { name: "politicalGroupRelationships_group_target", unique: true },
  },
  {
    collection: "billSwayOffers",
    key: { billId: 1, status: 1 },
    options: { name: "billSwayOffers_bill_status" },
  },
  {
    collection: "billSwayOffers",
    key: { groupId: 1, createdAt: -1 },
    options: { name: "billSwayOffers_group_createdAt" },
  },
  {
    collection: "billSwayOffers",
    key: { idempotencyKey: 1 },
    options: { name: "billSwayOffers_idempotencyKey", unique: true, sparse: true },
  },
  {
    collection: "billSwayOffers",
    key: { targetKind: 1, targetId: 1, status: 1 },
    options: { name: "billSwayOffers_target_status" },
  },
  // The district identity guard also serves country and state reads.
  {
    collection: "congressionalDistricts",
    key: { countryId: 1, stateId: 1, index: 1 },
    options: { name: "countryId_1_stateId_1_index_1", unique: true },
  },
  // Active-order expiry and cabinet country/position reads.
  {
    collection: "ministerialOrders",
    key: { active: 1, expiresTurn: 1 },
    options: { name: "ministerialOrders_active_expiresTurn" },
  },
  {
    collection: "ministerialOrders",
    key: { countryId: 1, active: 1, positionId: 1, orderId: 1 },
    options: { name: "ministerialOrders_countryId_active_positionId_orderId" },
  },
];

export async function seedLegacyCollectionIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of LEGACY_COLLECTION_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
