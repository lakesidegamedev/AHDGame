import { beforeEach, describe, expect, it, vi } from "vitest";
import { stateEffectsAndNationalAggregationPhase } from "@/simulation/phases/stateEffectsPhase";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { processEraCheckpointsTurn } from "@/lib/turn/eraCheckpointTurn";
import { hasPendingDemographicFlows, runDemographicFlows } from "@/lib/demographics/phase";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";

vi.mock("@/lib/demographics/phase", () => ({
  hasPendingDemographicFlows: vi.fn(async () => false),
  runDemographicFlows: vi.fn(async () => ({ regionsProcessed: 0, circuitBreakerTrips: 0 })),
}));

vi.mock("@/lib/turn/eraCheckpointTurn", () => ({
  processEraCheckpointsTurn: vi.fn(async () => ({ checkpointsActive: 0, statesUpdated: 0 })),
}));

// Regional phases gate on the country tier. The harness DB is empty, so the
// tier read is stubbed: nothing is background unless a test says so.
const backgroundCountries = new Set<string>();
vi.mock("@/lib/country/countryTier", () => ({
  loadCountryTiers: vi.fn(async () => ({
    tierOf: (countryId: string) => (backgroundCountries.has(countryId) ? "background" : "npp"),
    registeredIds: [],
    fullSimulationIds: [],
    backgroundIds: [...backgroundCountries],
  })),
}));

beforeEach(() => {
  backgroundCountries.clear();
  vi.mocked(loadCountryTiers).mockClear();
  vi.mocked(processEraCheckpointsTurn).mockClear();
  vi.mocked(hasPendingDemographicFlows).mockResolvedValue(false);
  vi.mocked(runDemographicFlows).mockClear();
});

/** Record phase boundaries without executing database work. */
function makeHarness(newTurn = 1000) {
  const events: string[] = [];
  const runtime = {
    runPhase: vi.fn(async (name: string, _fn: () => Promise<unknown>) => {
      events.push(`start:${name}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
      events.push(`end:${name}`);
      // The Bretton Woods shell reports what it did; the adapter records it
      // on phaseResults for turn logs. Other phases return null here.
      if (name === "brettonWoodsTurn") {
        return {
          enabled: true,
          goldCover: 1,
          suspended: [],
          floated: [],
          currenciesProcessed: 0,
        };
      }
      return null;
    }),
    markPhaseSkipped: vi.fn(async () => {}),
  };
  const context = {
    db: {},
    newTurn,
    currentYear: 2025,
    phaseResults: {} as Record<string, unknown>,
    gameState: { forexEnabled: true, startingYear: 2019 },
    gameNow: new Date("2025-01-01T00:00:00Z"),
    startTimeMs: Date.now(),
    warnings: [] as string[],
    phaseStatuses: {} as Record<string, unknown>,
  };
  return { events, runtime, context };
}

describe("stateEffectsAndNationalAggregation phase ordering", () => {
  it("scopes off-cadence demographic flows to v2 countries", async () => {
    const makeV2Harness = (turn: number, calendarTurn: number) => {
      const harness = makeHarness(turn);
      harness.context.gameState = {
        ...harness.context.gameState,
        worldEpochId: "world",
        resetWorldId: "reset",
        metricsSystemVersion: "v2",
        resetVersionSeeds: {
          metrics: {
            worldId: "reset",
            revision: RESET_V2_SEED_REVISION.metrics,
            sourceTurn: 1,
            completedAt: "complete",
            verificationHash: "verified",
          },
        },
      } as never;
      return { ...harness, context: { ...harness.context, calendarTurn } };
    };
    for (const [turn, calendarTurn, expectedScope] of [
      [1000, 1000, "v2"],
      [1001, 1001, "all"],
      [1000, 1, "all"],
    ] as const) {
      const harness = makeV2Harness(turn, calendarTurn);
      await stateEffectsAndNationalAggregationPhase.execute(
        harness.context as never,
        harness.runtime as never
      );
      const flow = harness.runtime.runPhase.mock.calls.find(
        ([name]) => name === "demographicFlows"
      );
      expect(flow).toBeDefined();
      await flow![1]();
      expect(runDemographicFlows).toHaveBeenLastCalledWith(
        harness.context.db,
        turn,
        "world",
        expect.any(Object),
        expect.any(Number),
        expectedScope
      );
    }
    vi.mocked(hasPendingDemographicFlows).mockResolvedValue(true);
    const pending = makeV2Harness(1000, 1000);
    await stateEffectsAndNationalAggregationPhase.execute(
      pending.context as never,
      pending.runtime as never
    );
    const flow = pending.runtime.runPhase.mock.calls.find(([name]) => name === "demographicFlows");
    await flow![1]();
    expect(runDemographicFlows).toHaveBeenLastCalledWith(
      pending.context.db,
      1000,
      "world",
      expect.any(Object),
      expect.any(Number),
      "all"
    );
  });
  it("runs scaled macro work on slot zero and at year start", async () => {
    const slot = makeHarness(1000);
    await stateEffectsAndNationalAggregationPhase.execute(
      slot.context as never,
      slot.runtime as never
    );
    expect(slot.events).toContain("start:fiscalBaseGrowth");
    expect(slot.events).toContain("start:economicModel");

    const yearStart = makeHarness(1001);
    await stateEffectsAndNationalAggregationPhase.execute(
      { ...yearStart.context, calendarTurn: 1 } as never,
      yearStart.runtime as never
    );
    expect(yearStart.events).toContain("start:fiscalBaseGrowth");
    expect(yearStart.events).toContain("start:economicModel");

    const skipped = makeHarness(1002);
    await stateEffectsAndNationalAggregationPhase.execute(
      skipped.context as never,
      skipped.runtime as never
    );
    expect(skipped.runtime.markPhaseSkipped).toHaveBeenCalledWith(
      "fiscalBaseGrowth",
      "conditional",
      "Skipped by scaled cadence."
    );
  });
  it("staggers state ownership concentration and allows an every-turn override", async () => {
    const skipped = makeHarness(1000);
    await stateEffectsAndNationalAggregationPhase.execute(
      skipped.context as never,
      skipped.runtime as never
    );
    expect(skipped.events).not.toContain("start:stateOwnershipConcentration");
    const due = makeHarness(1003);
    await stateEffectsAndNationalAggregationPhase.execute(
      due.context as never,
      due.runtime as never
    );
    expect(due.events).toContain("start:stateOwnershipConcentration");
    vi.stubEnv("AHD_SOCI_EVERY_TURNS", "1");
    const everyTurn = makeHarness(1000);
    await stateEffectsAndNationalAggregationPhase.execute(
      everyTurn.context as never,
      everyTurn.runtime as never
    );
    expect(everyTurn.events).toContain("start:stateOwnershipConcentration");
    vi.unstubAllEnvs();
  });

  it("runs political metrics on its staggered turn", async () => {
    const skipped = makeHarness(1001);
    await stateEffectsAndNationalAggregationPhase.execute(
      skipped.context as never,
      skipped.runtime as never
    );
    expect(skipped.events).not.toContain("start:politicalMetricsDynamics");
    const due = makeHarness(1003);
    await stateEffectsAndNationalAggregationPhase.execute(
      due.context as never,
      due.runtime as never
    );
    expect(due.events).toContain("start:politicalMetricsDynamics");
  });
  it("spreads the four drift phases across distinct turns", async () => {
    for (const [turn, due] of [
      [1000, "independenceDesireDrift"],
      [1001, "demographicFlows"],
      [1002, "demographicEffects"],
      [1003, "politicalMetricsDynamics"],
    ] as const) {
      const harness = makeHarness(turn);
      await stateEffectsAndNationalAggregationPhase.execute(
        harness.context as never,
        harness.runtime as never
      );
      expect(harness.events).toContain(`start:${due}`);
      for (const phase of [
        "independenceDesireDrift",
        "demographicEffects",
        "politicalMetricsDynamics",
      ]) {
        if (phase === due) continue;
        expect(harness.runtime.markPhaseSkipped).toHaveBeenCalledWith(
          phase,
          "conditional",
          "cadence"
        );
      }
    }
  });
  it("keeps era checkpoints on skipped demographic-effect turns", async () => {
    const harness = makeHarness(1000);
    await stateEffectsAndNationalAggregationPhase.execute(
      harness.context as never,
      harness.runtime as never
    );
    expect(harness.runtime.markPhaseSkipped).toHaveBeenCalledWith(
      "demographicEffects",
      "conditional",
      "cadence"
    );
    expect(processEraCheckpointsTurn).toHaveBeenCalledWith(harness.context.db, 1000, "US");
  });
  it("runs drift every turn in a simulation sandbox", async () => {
    const harness = makeHarness(1001);
    const context = { ...harness.context, config: { simSandbox: true } };
    await stateEffectsAndNationalAggregationPhase.execute(
      context as never,
      harness.runtime as never
    );
    expect(harness.events).toContain("start:independenceDesireDrift");
    expect(harness.events).toContain("start:demographicEffects");
    expect(harness.events).toContain("start:politicalMetricsDynamics");
  });
  it("serializes crisis, navair, ministerial, and policy phases before the metric engine", async () => {
    const { events, runtime, context } = makeHarness(1000);

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    const idx = (event: string) => {
      const i = events.indexOf(event);
      expect(i, `${event} must be recorded`).toBeGreaterThanOrEqual(0);
      return i;
    };

    // Strict serialization: each writer fully completes before the next starts.
    expect(idx("end:crisisTurn")).toBeLessThan(idx("start:crisisV2Turn"));
    expect(idx("end:crisisV2Turn")).toBeLessThan(idx("start:navairOperations"));
    expect(idx("end:navairOperations")).toBeLessThan(idx("start:ministerialOrders"));
    expect(idx("end:ministerialOrders")).toBeLessThan(idx("start:policyEffects"));
    expect(idx("end:regionalBudgetProcessing")).toBeLessThan(idx("start:policyEffects"));

    // The metric engine consumes the settled metric values and must run after
    // the last writer finishes.
    expect(idx("end:policyEffects")).toBeLessThan(idx("start:metricEngine"));
  });

  it("isolates conflicting writers while keeping independent work parallel", async () => {
    vi.stubEnv("AHD_REGIONAL_BUDGET_EVERY_TURNS", "1");
    try {
      const { events, runtime, context } = makeHarness(1003);
      await stateEffectsAndNationalAggregationPhase.execute(
        { ...context, config: { simSandbox: true } } as never,
        runtime as never
      );
      const before = (earlier: string, later: string) => {
        expect(events).toContain(earlier);
        expect(events).toContain(later);
        expect(events.indexOf(earlier)).toBeLessThan(events.indexOf(later));
      };

      for (const phase of [
        "demographicEffects",
        "frontierRaces",
        "cnPresidentSync",
        "regionalBudgetProcessing",
        "jpRegionalBudgetProcessing",
      ]) {
        before(`start:${phase}`, "end:crisisTurn");
      }
      before("end:crisisTurn", "start:bucketApprovalDecay");
      before("start:bucketApprovalDecay", "end:crisisV2Turn");
      before("end:bucketApprovalDecay", "start:nppStanceDrift");

      for (const phase of [
        "ministerialOrders",
        "regionalBudgetProcessing",
        "jpRegionalBudgetProcessing",
      ]) {
        before(`end:${phase}`, "start:intelligenceTurn");
        before(`end:${phase}`, "start:investorConfidenceDecay");
        before(`end:${phase}`, "start:stateOwnershipConcentration");
        before(`end:${phase}`, "start:subsidyBudget");
        before(`end:${phase}`, "start:policyEffects");
      }
      before("start:policyEffects", "end:intelligenceTurn");
      for (const phase of [
        "crisisV2Turn",
        "ministerialOrders",
        "regionalBudgetProcessing",
        "jpRegionalBudgetProcessing",
        "subsidyBudget",
        "stateOwnershipConcentration",
      ]) {
        before(`end:${phase}`, "start:politicalMetricsDynamics");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("starts the year crossing phases together before national metrics", async () => {
    const { events, runtime, context } = makeHarness();
    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);
    const phases = [
      "eraCrossing",
      "metricActivation",
      "cabinetYearCrossing",
      "militaryBranchYearCrossing",
    ];
    const starts = phases.map((phase) => events.indexOf(`start:${phase}`));
    const ends = phases.map((phase) => events.indexOf(`end:${phase}`));
    expect(Math.min(...starts)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...starts)).toBeLessThan(Math.min(...ends));
    expect(Math.max(...ends)).toBeLessThan(events.indexOf("start:nationalMetrics"));
  });

  it("skips RU regional budgets without running them when RU is background", async () => {
    backgroundCountries.add("RU");
    const { events, runtime, context } = makeHarness(1000);

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    expect(events).not.toContain("start:ruRegionalBudgetProcessing");
    expect(runtime.markPhaseSkipped).toHaveBeenCalledWith(
      "ruRegionalBudgetProcessing",
      "conditional",
      "skipped: RU is a background country"
    );
    // One shared tier read for every regional phase that turn.
    expect(loadCountryTiers).toHaveBeenCalledTimes(1);
  });

  it("runs RU regional budgets when RU is fully simulated and the phase is due", async () => {
    const { events, runtime, context } = makeHarness(1000);

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    expect(events).toContain("start:ruRegionalBudgetProcessing");
  });

  it("does not read tiers for RU on a turn its regional budget is not due", async () => {
    backgroundCountries.add("RU");
    const { events, runtime, context } = makeHarness(1001);

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    expect(events).not.toContain("start:ruRegionalBudgetProcessing");
    expect(runtime.markPhaseSkipped).toHaveBeenCalledWith(
      "ruRegionalBudgetProcessing",
      "conditional",
      expect.stringContaining("regional budgets run every")
    );
    expect(loadCountryTiers).not.toHaveBeenCalled();
  });

  it("waits for the due JP regional settlement before applying policy effects", async () => {
    const { events, runtime, context } = makeHarness(1001);

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    expect(events.indexOf("end:jpRegionalBudgetProcessing")).toBeLessThan(
      events.indexOf("start:policyEffects")
    );
  });

  it("keeps non-conflicting phases parallel with the serialized writer chain", async () => {
    const { events, runtime, context } = makeHarness(1002);

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    // demographicEffects (no stateMetrics writes) still starts in the same
    // scheduling tick as crisisTurn - i.e. before crisisTurn has ended -
    // proving the fix did not serialize the whole Promise.all.
    const demoStart = events.indexOf("start:demographicEffects");
    const crisisEnd = events.indexOf("end:crisisTurn");
    expect(demoStart).toBeGreaterThanOrEqual(0);
    expect(demoStart).toBeLessThan(crisisEnd);
  });

  // Issue #7: the Bretton Woods exit is built, tested and flagged on, but the
  // turn never reaches it - no phase in this sequence invokes the mechanic, so
  // a flagged-on world can never suspend convertibility. The exit must run on
  // the real player-facing entry path: after inflationRecalc (which settles
  // the US inflation gap the gold-cover drain reads) and before forexTurn
  // (which applies the regime's band and drift the same turn).
  it("reaches the Bretton Woods exit between inflationRecalc and forexTurn", async () => {
    const { events, runtime, context } = makeHarness();

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    const idx = (event: string) => {
      const i = events.indexOf(event);
      expect(i, `${event} must be recorded`).toBeGreaterThanOrEqual(0);
      return i;
    };

    expect(idx("end:inflationRecalc")).toBeLessThan(idx("start:brettonWoodsTurn"));
    expect(idx("end:brettonWoodsTurn")).toBeLessThan(idx("start:forexTurn"));

    // The adapter records the shell's report on phaseResults for turn logs.
    expect(context.phaseResults).toMatchObject({
      brettonWoodsTurn: {
        enabled: true,
        goldCover: 1,
        suspended: [],
        floated: [],
        currenciesProcessed: 0,
      },
    });
  });

  it("leaves reporting snapshots to the post-lock phases", async () => {
    const { events, runtime, context } = makeHarness();

    await stateEffectsAndNationalAggregationPhase.execute(context as never, runtime as never);

    const idx = (event: string) => {
      const i = events.indexOf(event);
      expect(i, `${event} must be recorded`).toBeGreaterThanOrEqual(0);
      return i;
    };

    idx("end:longHorizonContext");
    for (const phase of [
      "approvalSnapshot",
      "interestRateSnapshot",
      "metricHistory",
      "stockExchangeSnapshot",
      "wealthListSnapshot",
      "partyMemberCountReconcile",
      "topSectorsRecompute",
    ]) {
      expect(events).not.toContain(`start:${phase}`);
    }

    // Pure reporting runs after the lock is released (postLockReportingPhases.ts).
    for (const phase of [
      "gameHealthSnapshot",
      "resetMetricRefresh",
      "partyHistorySnapshot",
      "researchTelemetry",
      "portfolioSnapshot",
      "corpPortfolioSnapshot",
      "investorRankingSnapshot",
    ]) {
      expect(events).not.toContain(`start:${phase}`);
    }

    expect(context.phaseResults.approvalSnapshot).toBeUndefined();
  });
});
