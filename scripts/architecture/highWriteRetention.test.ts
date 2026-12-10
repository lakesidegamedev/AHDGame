import { describe, expect, it } from "vitest";
import { collectSeedIndexPlan, isTtlIndex } from "@/lib/admin/seed/indexes/plan";
import { SEED_MANIFEST } from "@/lib/admin/seed/seedManifest";
import { RETENTION_POLICIES } from "@/lib/retention/policy";

const highWriteCollections = [
  "actionAuditLog",
  "actionLogs",
  "actionLogArchives",
  "activityLog",
  "analyticsRecords",
  "apiAbuseScans",
  "apiAccessLog",
  "approvalTelemetry",
  "auditAnomalies",
  "bankLoans",
  "bankMoneyMoves",
  "bargainingCampaigns",
  "bondHistory",
  "bonds",
  "checkpointRuns",
  "collectiveAgreements",
  "commodityFlows",
  "commodityPriceHistory",
  "corporateSectors",
  "corporationCountryHistory",
  "corporationHistory",
  "corporationPortfolioHistory",
  "countryTurnTelemetry",
  "defenceBoardOffers",
  "federalBudgetSnapshots",
  "financialTxLog",
  "fundFloatSettlements",
  "gameHealthSnapshots",
  "indexFundRedemptionQueue",
  "indexFundSnapshots",
  "indexFundTransactions",
  "investorRankingSnapshots",
  "ledgerEntries",
  "macroTelemetry",
  "marketCapTicks",
  "marketIndexIntraday",
  "moneySupplySnapshots",
  "nationalPartyElections",
  "nonAtomicMoneyFlowReceipts",
  "notifications",
  "nppInfluenceAttempts",
  "nppVotePredictions",
  "orgRegLedger",
  "parliamentSeatsHistory",
  "partyPoliticalStrengthLedger",
  "playerIncomeTaxAssessments",
  "portfolioHistory",
  "primarySnapshots",
  "producerEconomyTurnChunks",
  "producerEconomyTurns",
  "productAdvertisingClearances",
  "rateLimitBuckets",
  "securityTelemetry",
  "sentimentPulses",
  "shareOrders",
  "shareTradeHistory",
  "statePartyElections",
  "stockExchangeSnapshots",
  "supplyAgreements",
  "supplyListings",
  "tradeFlowSnapshots",
  "tradeHistory",
  "treasuryTransactions",
  "turnLogs",
  "wealthListHistory",
  "wealthListSnapshots",
  "wireEvents",
] as const;

const owningJobs: Partial<Record<(typeof highWriteCollections)[number], string>> = {
  bankMoneyMoves: "retention/moneyJournalPrune",
  ledgerEntries: "retention/moneyJournalPrune",
  commodityFlows: "turn/commodity/persistence",
  commodityPriceHistory: "turn/commodity/persistence",
  corporationCountryHistory: "turn/corporationCountrySnapshot",
  parliamentSeatsHistory: "turn/parliamentSeatsSnapshot",
  producerEconomyTurns: "retention/producerReceiptPrune",
  producerEconomyTurnChunks: "retention/producerReceiptPrune",
};

const exemptions: Partial<Record<(typeof highWriteCollections)[number], string>> = {
  actionLogArchives:
    "Packed per-character historical events replace raw logs and are cleared on character retirement or world reset.",
  approvalTelemetry: "Full raw turn series is the explicit world-raw-full approval export policy.",
  bankLoans: "Outstanding loan balances and repayment terms are active financial state.",
  bargainingCampaigns:
    "Current negotiations and their resolution history are labor-system records.",
  bondHistory: "Per-bond settlement and interest history support financial reconciliation.",
  bonds: "Debt instruments define obligations and holdings for all issuer classes.",
  collectiveAgreements: "Active negotiated pay and labor terms drive producer decisions.",
  corporateSectors: "Plants, financial state and production queues are active simulation inputs.",
  defenceBoardOffers: "Procurement offers preserve bid, decision and settlement state.",
  federalBudgetSnapshots: "One snapshot per country and fiscal year for public budget history.",
  fundFloatSettlements: "Settlement records reconcile fund float and track money movements.",
  indexFundRedemptionQueue:
    "Pending redemption work and its settlement status are financial state.",
  investorRankingSnapshots: "The global ranking document is overwritten by the producer.",
  macroTelemetry: "Full raw turn series is the explicit world-raw-full macro export policy.",
  marketCapTicks: "The market chart serves requested historical quarter-hour candles.",
  marketIndexIntraday: "The market chart uses historical observed highs and lows per turn.",
  moneySupplySnapshots: "Inflation and market-pool logic use historical money-supply baselines.",
  nationalPartyElections: "Election records preserve results and current contests.",
  notifications:
    "Unread alerts remain player-visible and notification identity is used for deduplication.",
  nppInfluenceAttempts: "Election displays and influence limits read recorded attempts.",
  nppVotePredictions: "Forecast records are keyed by legislator and bill and inform open votes.",
  playerIncomeTaxAssessments:
    "Assessment rows preserve tax liabilities and reconciliation history.",
  productAdvertisingClearances: "Clearance and approval records govern advertising eligibility.",
  shareOrders: "Open order terms and order status support settlement and market reads.",
  shareTradeHistory: "Trade history serves charts and stock-tax cost reconstruction.",
  statePartyElections: "Election records preserve results and current contests.",
  stockExchangeSnapshots: "The producer overwrites a fixed document per exchange.",
  supplyAgreements: "Active agreements drive trade and preserve contract terms.",
  supplyListings: "Active offers are market state and support agreement formation.",
  tradeFlowSnapshots:
    "Historical public trade reads and live economy inputs share the stored snapshots.",
  tradeHistory: "Currency trade history supports settlement recovery and player history.",
  wealthListSnapshots: "The latest global wealth list per exchange is overwritten by the producer.",
};

describe("high-write collection retention", () => {
  it("accounts for each audited collection and every declared archive policy", async () => {
    const indexedTtls = new Set(
      (await collectSeedIndexPlan()).filter(isTtlIndex).map((p) => p.collection)
    );
    const archived = new Set<string>(RETENTION_POLICIES.map((p) => p.collection));
    const manifest = new Set(SEED_MANIFEST.map((entry) => entry.name));
    const audited = new Set<string>(highWriteCollections);

    expect(highWriteCollections.filter((name) => !manifest.has(name))).toEqual([]);
    expect(RETENTION_POLICIES.filter((p) => !audited.has(p.collection))).toEqual([]);
    expect(
      highWriteCollections.filter(
        (name) =>
          !indexedTtls.has(name) && !archived.has(name) && !owningJobs[name] && !exemptions[name]
      )
    ).toEqual([]);
  });
});
