import { describe, expect, it } from "vitest";
import {
  analyzePhaseCriticality,
  formatProofSummaryMarkdown,
  projectTurnTimeReduction,
} from "./turnCriticalPath";

const at = (ms: number) => new Date(Date.UTC(2026, 8, 30, 12, 0, 0, ms)).toISOString();
const phase = (
  a: number,
  b: number,
  substeps?: Record<
    string,
    { ms: number; calls?: number; threadCpuMs?: number; roundTrips?: number }
  >
) => ({
  status: "completed",
  startedAt: at(a),
  completedAt: at(b),
  ...(substeps ? { substeps } : {}),
});

describe("analyzePhaseCriticality", () => {
  it("computes solo, barrier-limiting, hidden, and slack time across overlapping waves", () => {
    const analysis = analyzePhaseCriticality({
      turn: 1201,
      realTime: at(0),
      durationMs: 10_000,
      phaseStatuses: {
        corporationTurn: phase(0, 10_000),
        bankingTurn: phase(0, 6_000),
        bondTurn: phase(2_000, 8_000),
        skipped: { status: "skipped" },
      },
    });

    expect(analysis.coveredMs).toBe(10_000);
    expect(analysis.tier).toBe("quiet");
    expect(analysis.phases.corporationTurn).toEqual({
      phase: "corporationTurn",
      rawMs: 10_000,
      soloMs: 2_000,
      barrierLimitingMs: 8_000,
      hiddenMs: 0,
      slackToNextSiblingMs: 2_000,
    });
    expect(analysis.phases.bankingTurn).toEqual({
      phase: "bankingTurn",
      rawMs: 6_000,
      soloMs: 0,
      barrierLimitingMs: 0,
      hiddenMs: 6_000,
      slackToNextSiblingMs: 0,
    });
    expect(analysis.phases.bondTurn).toEqual({
      phase: "bondTurn",
      rawMs: 6_000,
      soloMs: 0,
      barrierLimitingMs: 0,
      hiddenMs: 6_000,
      slackToNextSiblingMs: 0,
    });
  });

  it("reports zero slack when two phases finish at the same barrier", () => {
    const analysis = analyzePhaseCriticality({
      turn: 1204,
      realTime: at(0),
      durationMs: 5_000,
      phaseStatuses: {
        corporationTurn: phase(0, 5_000),
        bankingTurn: phase(1_000, 5_000),
      },
    });

    expect(analysis.tier).toBe("nppAction");
    expect(analysis.phases.corporationTurn?.slackToNextSiblingMs).toBe(0);
    expect(analysis.phases.bankingTurn?.slackToNextSiblingMs).toBe(0);
    expect(analysis.phases.corporationTurn?.barrierLimitingMs).toBe(4_000);
    expect(analysis.phases.bankingTurn?.barrierLimitingMs).toBe(4_000);
  });
});

describe("projectTurnTimeReduction", () => {
  it("projects substep scale reductions without overstating hidden savings", () => {
    const logs = [
      {
        turn: 1201,
        realTime: at(0),
        durationMs: 10_000,
        phaseStatuses: {
          corporationTurn: phase(0, 10_000, { "cash.write": { ms: 4_000, calls: 1 } }),
          bankingTurn: phase(0, 8_000),
        },
      },
      {
        turn: 1204,
        realTime: at(0),
        durationMs: 12_000,
        phaseStatuses: {
          corporationTurn: phase(0, 12_000, { "cash.write": { ms: 6_000, calls: 1 } }),
          bankingTurn: phase(0, 6_000),
        },
      },
    ];

    const summary = projectTurnTimeReduction(logs, [
      { phase: "corporationTurn", substep: "cash.write", scaleFactor: 0.25 },
    ]);

    // Turn 1201: saving 3000ms on corporationTurn stops at bankingTurn's 8000ms barrier.
    expect(summary.turns[0]?.soloLowerBoundSavedMs).toBe(2_000);
    expect(summary.turns[0]?.barrierProjectedSavedMs).toBe(2_000);
    expect(summary.turns[0]?.projectedWallMs).toBe(8_000);

    // Turn 1204: saving 4500ms on corporationTurn finishes at 7500ms (still above 6000ms).
    expect(summary.turns[1]?.soloLowerBoundSavedMs).toBe(4_500);
    expect(summary.turns[1]?.barrierProjectedSavedMs).toBe(4_500);
    expect(summary.turns[1]?.projectedWallMs).toBe(7_500);

    expect(summary.overall.turns).toBe(2);
    expect(summary.overall.meanBarrierSavedMs).toBe(3_250);
    expect(summary.byTier.quiet.turns).toBe(1);
    expect(summary.byTier.nppAction.turns).toBe(1);
    expect(summary.byTier.fundRebalance.turns).toBe(0);
  });

  it("avoids double-counting overlapping reductions on the same phase", () => {
    const log = {
      turn: 1248,
      realTime: at(0),
      durationMs: 10_000,
      phaseStatuses: {
        bankingTurn: phase(0, 10_000, { recovery: { ms: 5_000 } }),
      },
    };

    const summary = projectTurnTimeReduction(
      [log],
      [
        { phase: "bankingTurn", substep: "recovery", savedMs: 4_000 },
        { phase: "bankingTurn", substep: "recovery", scaleFactor: 0.5 },
        { phase: "bankingTurn", savedMs: 3_000 },
      ]
    );

    expect(summary.turns[0]?.barrierProjectedSavedMs).toBe(4_000);
    expect(summary.turns[0]?.projectedWallMs).toBe(6_000);
    expect(summary.byTier.fundRebalance.medianBarrierSavedMs).toBe(4_000);
  });

  it("projects overlapWith savings for sequential phases and caps at baseline wall", () => {
    const log = {
      turn: 1202,
      realTime: at(0),
      durationMs: 10_000,
      phaseStatuses: {
        closingReports: phase(0, 6_000),
        ledgerReconcile: phase(6_000, 10_000),
      },
    };

    const summary = projectTurnTimeReduction(
      [log],
      [{ phase: "ledgerReconcile", overlapWith: "closingReports" }]
    );

    expect(summary.turns[0]?.overlapSavedMs).toBe(4_000);
    expect(summary.turns[0]?.barrierProjectedSavedMs).toBe(4_000);
    expect(summary.turns[0]?.projectedWallMs).toBe(6_000);

    const withShrink = projectTurnTimeReduction(
      [log],
      [
        { phase: "closingReports", savedMs: 3_000 },
        { phase: "ledgerReconcile", overlapWith: "closingReports" },
      ]
    );

    // closingReports drops to 3000ms, so ledgerReconcile (4000ms) overlaps 3000ms.
    expect(withShrink.turns[0]?.overlapSavedMs).toBe(3_000);
    expect(withShrink.turns[0]?.barrierProjectedSavedMs).toBe(6_000);
    expect(withShrink.turns[0]?.projectedWallMs).toBe(4_000);
  });

  it("formats concise markdown without em or en dashes", () => {
    const markdown = formatProofSummaryMarkdown({
      slice: "treasury-prepare",
      targetPhase: "treasuryTurn",
      targetSubstep: "sovereignCoupons.prepare",
      mode: "mongo",
      parityOk: true,
      latencyMs: 1,
      pairs: 5,
      baseline: {
        roundTrips: 100,
        documents: 4000,
        bytes: 4_194_304,
        writeCommands: 0,
        documentsWritten: 0,
        writeBytes: 0,
        medianWallMs: 250,
        medianThreadCpuMs: 80,
        medianLatencyAdjustedWallMs: 350,
        rssPeakBytes: 104_857_600,
      },
      candidate: {
        roundTrips: 12,
        documents: 40,
        bytes: 65_536,
        writeCommands: 0,
        documentsWritten: 0,
        writeBytes: 0,
        medianWallMs: 25,
        medianThreadCpuMs: 10,
        medianLatencyAdjustedWallMs: 37,
        rssPeakBytes: 94_371_840,
      },
      baselineExplain: [
        {
          name: "batchWindow",
          winningPlanStage: "COLLSCAN",
          hasCollscan: true,
          totalDocsExamined: 40000,
          totalKeysExamined: 0,
          nReturned: 25,
        },
      ],
      candidateExplain: [
        {
          name: "batchWindow",
          winningPlanStage: "IXSCAN",
          hasCollscan: false,
          totalDocsExamined: 25,
          totalKeysExamined: 25,
          nReturned: 25,
        },
      ],
    });

    expect(markdown).toContain("Turn Proof: `treasury-prepare`");
    expect(markdown).toContain("PASS");
    expect(markdown).toContain("COLLSCAN");
    expect(markdown).toContain("IXSCAN");
    expect(markdown.includes("\u2014")).toBe(false);
    expect(markdown.includes("\u2013")).toBe(false);
  });
});
