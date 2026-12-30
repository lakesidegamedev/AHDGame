import { ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileTurn } from "@/lib/ledger/reconcile";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";

const calls: Array<{ phase: string; turn: number }> = [];
const health = { severity: "ok" };

vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/ledger/reconcile", () => ({ reconcileTurn: vi.fn() }));
vi.mock("@/lib/turn/bondTurnLedger", () => ({
  flushTurnFinancialLog: vi.fn(async (_db: unknown, source: string, turn: number) => {
    calls.push({ phase: `flushTurnFinancialLog:${source}`, turn });
  }),
}));
vi.mock("@/lib/resetMetrics/refreshTurn", () => ({
  refreshResetMetricSnapshotsTurn: vi.fn(async ({ turn }: { turn: number }) => {
    calls.push({ phase: "resetMetricRefresh", turn });
    return { boards: 0, advanced: 0, replayed: 0 };
  }),
}));
vi.mock("@/lib/resetMetrics/collectOwnerReadings", () => ({
  collectResetMetricOwnerReadings: vi.fn(async () => ({})),
}));
vi.mock("@/lib/nationalGoals/nationalGoals", () => ({
  advanceNationalGoals: vi.fn(async () => ({ set: 0, met: 0 })),
}));
vi.mock("@/lib/utils/approvalSnapshotRun", () => ({
  snapshotApprovalsForTurn: vi.fn(async (_db: unknown, turn: number) => {
    calls.push({ phase: "approvalSnapshot", turn });
    return { countriesProcessed: 1 };
  }),
}));
vi.mock("@/lib/turn/interestRateSnapshot", () => ({
  snapshotInterestRateHistory: vi.fn(async (_db: unknown, turn: number) => {
    calls.push({ phase: "interestRateSnapshot", turn });
  }),
}));
vi.mock("@/lib/banking/publishLoanInterest", () => ({
  publishBankLoanInterestHistory: vi.fn(async (_db: unknown, turn: number) => {
    calls.push({ phase: "bankLoanInterestHistory", turn });
  }),
}));
vi.mock("@/lib/turn/gameHealthSnapshot", () => ({
  processGameHealthSnapshot: vi.fn(async (_db: unknown, turn: number, _y: number, ms: number) => {
    calls.push({ phase: "gameHealthSnapshot", turn });
    expect(ms).toBe(80_000);
    return { snapshotWritten: true, integrityCheckRan: false, health };
  }),
}));
vi.mock("@/lib/turn/partyHistorySnapshot", () => ({
  snapshotPartyHistory: vi.fn(async (_db: unknown, turn: number) => {
    calls.push({ phase: "partyHistorySnapshot", turn });
  }),
}));
vi.mock("@/lib/careerPosts/sync", () => ({ syncCareerPosts: vi.fn() }));
vi.mock("@/lib/country/background/countryBriefs", () => ({ processCountryBriefs: vi.fn() }));
vi.mock("@/lib/telemetry/longHorizon/telemetry", () => ({
  resolveLongHorizonContext: vi.fn(async () => ({})),
  resolveLongHorizonWorld: vi.fn(async () => ({})),
  appendMacroTelemetry: vi.fn(),
}));
vi.mock("@/lib/telemetry/research/countryTurn", () => ({
  appendCountryTurnTelemetry: vi.fn(async (_db: unknown, _ctx: unknown, turn: number) => {
    calls.push({ phase: "researchTelemetry", turn });
  }),
}));
vi.mock("@/lib/telemetry/research/securities", () => ({
  appendSecurityTelemetry: vi.fn(),
}));
vi.mock("@/lib/metricHistory", () => ({
  snapshotMetricHistory: vi.fn(async () => 0),
}));
vi.mock("@/lib/turn/partyOrg/reconcileMemberCounts", () => ({
  reconcilePartyMemberCounts: vi.fn(async () => ({ partiesUpdated: 0 })),
}));
vi.mock("@/lib/turn/state/topSectorsRecompute", () => ({
  processTopSectorsRecompute: vi.fn(async () => null),
}));
vi.mock("@/lib/economy/economicVitalSigns", () => ({
  snapshotEconomicVitalSigns: vi.fn(async () => null),
}));
vi.mock("@/lib/turn/portfolioSnapshot", () => ({
  snapshotPortfolioValues: vi.fn(async (turn: number) => {
    calls.push({ phase: "portfolioSnapshot", turn });
    return 7;
  }),
  snapshotCorporationPortfolioValues: vi.fn(async (turn: number) => {
    calls.push({ phase: "corpPortfolioSnapshot", turn });
  }),
}));
vi.mock("@/lib/turn/stockExchangeSnapshot", () => ({
  generateStockExchangeSnapshots: vi.fn(async () => {}),
  generateWealthListSnapshots: vi.fn(async () => {}),
  generateInvestorRankingSnapshot: vi.fn(async (turn: number) => {
    calls.push({ phase: "investorRankingSnapshot", turn });
  }),
}));

import { runCommittedTurnReporting } from "@/lib/turn/committedTurnReporting";

function harness(
  gameState: Record<string, unknown> | null,
  turn = 552,
  config: { ledgerShadow?: boolean; savingsAccountsMode?: string } = {}
) {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
  const findOne = vi.fn().mockResolvedValue(gameState);
  const vitalSigns = { updateOne: vi.fn(), findOne: vi.fn() };
  const collection = vi.fn((name: string) =>
    name === "economicVitalSigns" ? vitalSigns : { name, updateOne, findOne }
  );
  const context = {
    db: { collection },
    newTurn: turn,
    currentYear: 1961,
    config,
    gameState: { stockHoldingTaxStartTurn: 10 },
    warnings: [],
    phaseStatuses: {},
    phaseResults: {},
  };
  return { context, updateOne, collection, vitalSigns };
}

describe("runCommittedTurnReporting", () => {
  beforeEach(() => {
    calls.length = 0;
    vi.mocked(reconcileTurn).mockReset();
    vi.stubEnv("AHD_SNAPSHOT_EVERY_TURNS", "");
    vi.stubEnv("AHD_ANOMALY_SCAN_EVERY_TURNS", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refreshes v2 metrics from the committed game state before closing reports", async () => {
    const receipt = {
      worldId: "test-world",
      revision: RESET_V2_SEED_REVISION.metrics,
      sourceTurn: 1,
      completedAt: "2026-01-01T00:00:00.000Z",
      verificationHash: "test",
      countries: ["US"],
    };
    const v2 = {
      resetWorldId: "test-world",
      metricsSystemVersion: "v2",
      resetVersionSeeds: { metrics: receipt },
    };
    const { context } = harness({ currentTurn: 552, isProcessing: false, ...v2 });
    Object.assign(context.gameState, v2);
    await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId: null,
    });
    expect(calls[0]?.phase).toBe("gameHealthSnapshot");
    expect(calls[1]?.phase).toBe("resetMetricRefresh");
    expect(calls.findIndex((call) => call.phase === "interestRateSnapshot")).toBeGreaterThan(1);
  });

  it("grades health first, stamps every phase with the committed turn, and merges into the turn log", async () => {
    const { context, updateOne, collection } = harness({ currentTurn: 552, isProcessing: false });
    const turnLogId = new ObjectId();

    const result = await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId,
    });

    expect(calls[0]).toEqual({ phase: "gameHealthSnapshot", turn: 552 });
    expect(calls.map((c) => c.phase).sort()).toEqual(
      [
        "corpPortfolioSnapshot",
        "approvalSnapshot",
        "interestRateSnapshot",
        "bankLoanInterestHistory",
        "gameHealthSnapshot",
        "investorRankingSnapshot",
        "portfolioSnapshot",
      ].sort()
    );
    expect(calls.every((c) => c.turn === 552)).toBe(true);
    expect(result).toEqual({ health, healthWritten: true });

    // Only the turn log is written; gameState is read for the turn check, never updated.
    expect(updateOne).toHaveBeenCalledOnce();
    expect(collection).toHaveBeenCalledWith("turnLogs");
    const [filter, update] = updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: turnLogId });
    expect(update.$set.health).toBe(health);
    expect(update.$set.postLockReporting.status).toBe("completed");
    expect(update.$set["phaseStatuses.gameHealthSnapshot"].status).toBe("completed");
    expect(update.$set["phaseStatuses.ledgerReconcile"].reason).toBe("featureDisabled");
    expect(update.$set["phaseStatuses.investorRankingSnapshot"].status).toBe("completed");
    expect(update.$set["phases.portfolioSnapshot"]).toEqual({ charactersSnapshotted: 7 });
  });

  it("adds the post-lock ledger audit to the same turn's economic diagnostics", async () => {
    const turn = 552;
    const { context, updateOne, vitalSigns } = harness(
      { currentTurn: turn, isProcessing: false },
      turn,
      { ledgerShadow: true, savingsAccountsMode: "authoritative" }
    );
    const generatedAt = new Date();
    vitalSigns.findOne.mockResolvedValue({
      generatedAt,
      measurement: {
        confidence: "low",
        reasons: ["current_turn_reconciliation_unavailable", "commodity_flow_sample_empty"],
      },
    });
    vi.mocked(reconcileTurn).mockResolvedValue({
      turn,
      generatedAt,
      bankingMode: "authoritative",
      status: "red",
      entriesChecked: 3,
      trialBalance: { status: "red", unbalancedCount: 1, findings: [] },
      stockVsFlow: {
        status: "green",
        skipped: true,
        divergentCount: null,
        findings: [],
        byKind: [],
      },
      moneySupply: { status: "green", findings: [] },
      unattributed: [],
    });

    await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId: new ObjectId(),
    });

    expect(reconcileTurn).toHaveBeenCalledWith(context.db, turn, {
      savingsAccountsMode: "authoritative",
    });
    expect(vitalSigns.updateOne).toHaveBeenCalledWith(
      { _id: `turn:${turn}`, "reconciliation.status": "unavailable", generatedAt },
      {
        $set: {
          measurement: {
            confidence: "low",
            reasons: ["reconciliation_red", "stock_vs_flow_skipped", "commodity_flow_sample_empty"],
          },
          reconciliation: {
            status: "red",
            trialBalanceUnbalancedCount: 1,
            stockVsFlowDivergentCount: null,
            stockVsFlowSkipped: true,
            moneySupplyFindingCount: 0,
            stockVsFlowByKind: null,
          },
        },
      }
    );
    const { $set } = updateOne.mock.calls[0][1];
    expect($set["phases.ledgerReconcile"]).toEqual({
      status: "red",
      entriesChecked: 3,
      unbalancedCount: 1,
      stockVsFlowDivergences: null,
    });
    expect($set.postLockReporting.warnings).toEqual([
      `[ledger] 1 unbalanced ledger entry at turn ${turn}`,
    ]);
  });

  it.each<[number, string[], boolean]>([
    [
      1,
      ["investorRankingSnapshot", "partyHistorySnapshot", "researchTelemetry", "careerPostSync"],
      true,
    ],
    [
      2,
      ["investorRankingSnapshot", "partyHistorySnapshot", "researchTelemetry", "careerPostSync"],
      true,
    ],
    [552, ["investorRankingSnapshot"], true],
    [553, ["partyHistorySnapshot"], false],
    [554, ["researchTelemetry"], false],
    [555, ["careerPostSync"], true],
  ])("uses the snapshot cadences on turn %i", async (turn, due, portfoliosDue) => {
    const { context, updateOne } = harness({ currentTurn: turn, isProcessing: false }, turn);
    await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId: new ObjectId(),
    });

    const { $set } = updateOne.mock.calls[0][1];
    for (const phase of [
      "investorRankingSnapshot",
      "partyHistorySnapshot",
      "researchTelemetry",
      "careerPostSync",
    ]) {
      expect($set[`phaseStatuses.${phase}`].status).toBe(
        due.includes(phase) ? "completed" : "skipped"
      );
    }
    for (const phase of ["portfolioSnapshot", "corpPortfolioSnapshot"]) {
      expect($set[`phaseStatuses.${phase}`].status).toBe(portfoliosDue ? "completed" : "skipped");
    }
    expect("phases.portfolioSnapshot" in $set).toBe(portfoliosDue);
    expect($set["phaseStatuses.gameHealthSnapshot"].status).toBe("completed");
  });

  it("honors the snapshot and anomaly scan environment overrides", async () => {
    vi.stubEnv("AHD_SNAPSHOT_EVERY_TURNS", "1");
    vi.stubEnv("AHD_ANOMALY_SCAN_EVERY_TURNS", "2");
    const turn = 554;
    const { context, updateOne } = harness({ currentTurn: turn, isProcessing: false }, turn);
    await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId: new ObjectId(),
    });

    const { $set } = updateOne.mock.calls[0][1];
    for (const phase of [
      "investorRankingSnapshot",
      "partyHistorySnapshot",
      "researchTelemetry",
      "careerPostSync",
      "portfolioSnapshot",
      "corpPortfolioSnapshot",
    ]) {
      expect($set[`phaseStatuses.${phase}`].status).toBe("completed");
    }
  });

  it("writes nothing for a turn the world has already moved past", async () => {
    const { context, updateOne } = harness({ currentTurn: 553, isProcessing: false });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId: new ObjectId(),
    });

    expect(calls).toEqual([]);
    expect(result).toEqual({ health: null, healthWritten: false });
    const update = updateOne.mock.calls[0][1];
    expect(update.$set.postLockReporting.status).toBe("stopped");
    expect(update.$set["phaseStatuses.gameHealthSnapshot"].status).toBe("skipped");
    warn.mockRestore();
  });

  it("never throws, so a committed turn cannot fall into the failure path", async () => {
    const { context, updateOne } = harness({ currentTurn: 552, isProcessing: false });
    updateOne.mockRejectedValueOnce(new Error("primary stepped down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      runCommittedTurnReporting({
        context: context as never,
        committedDurationMs: 80_000,
        turnLogId: new ObjectId(),
      })
    ).resolves.toEqual({ health: null, healthWritten: false });
    error.mockRestore();
  });

  it("runs without a turn log in singleplayer", async () => {
    const { context, updateOne } = harness({ currentTurn: 552, isProcessing: false });
    const result = await runCommittedTurnReporting({
      context: context as never,
      committedDurationMs: 80_000,
      turnLogId: null,
    });
    expect(result.healthWritten).toBe(true);
    expect(updateOne).not.toHaveBeenCalled();
  });
});
