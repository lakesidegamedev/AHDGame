import { describe, expect, it, vi } from "vitest";
import { getTurnPhaseRegistry } from "@/simulation/phases/turnPhaseRegistry";
import { TURN_PHASE_NAMES } from "@/simulation/phases/turnPhaseNames";
import { resolveTurnEngine } from "@/simulation/engine/turnEngine";
import { postLockReportingSteps } from "@/simulation/phases/postLockReportingPhases";

describe("turn phase registry", () => {
  it("stops turn advancement when player-tax settlement fails", async () => {
    const adapter = getTurnPhaseRegistry().find((entry) => entry.key === "playerIncomeTax")!;
    await expect(
      adapter.execute(
        { phaseStatuses: { playerIncomeTax: { status: "failed" } }, warnings: [] } as never,
        { runPhase: vi.fn().mockResolvedValue(null) } as never
      )
    ).rejects.toThrow("resume this turn");
  });
  it("preserves the in-lock execution order through the closing snapshots", () => {
    const keys = getTurnPhaseRegistry().map((entry) => entry.key);

    expect(keys).toEqual([
      "expiredBannedShareholderCleanup",
      "inactiveShareholderShareRelease",
      "resourceAndFinanceStart",
      "financialTail",
      "demographicsAndPartySetup",
      "billsCampaignsAndActivity",
      "electionResolutionAndGovernment",
      "electionCoverageAndSuccession",
      "fiscalYearBoundary",
      "stateEffectsAndNationalAggregation",
      "indexFunds",
      "playerIncomeTax",
      "ledgerBalanceSnapshot",
    ]);
  });

  it("runs npcBankPolicyTurn immediately before bankingTurn", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(phaseIndex.get("npcBankPolicyTurn"), "npcBankPolicyTurn must be registered").not.toBe(
      undefined
    );
    expect(phaseIndex.get("npcBankPolicyTurn")).toBe(
      (phaseIndex.get("savingsInterestTurn") ?? -1) + 1
    );
    expect(phaseIndex.get("bankingTurn"), "bankingTurn must be registered").not.toBe(undefined);
    expect(phaseIndex.get("bankingTurn")).toBe((phaseIndex.get("npcBankPolicyTurn") ?? -1) + 1);
  });

  describe("fiscal year boundary calendar", () => {
    const fiscalYearAdapter = () => {
      const adapter = getTurnPhaseRegistry().find((entry) => entry.key === "fiscalYearBoundary");
      expect(adapter).toBeDefined();
      return adapter!;
    };

    it("does not roll over while a founding election pins the calendar", async () => {
      const phaseResults = {} as Record<string, unknown>;
      const runtime = { runPhase: vi.fn(), markPhaseSkipped: vi.fn() };

      await fiscalYearAdapter().execute(
        {
          db: {} as never,
          newTurn: 40,
          calendarTurn: 1,
          currentYear: 1953,
          phaseResults,
        } as never,
        runtime as never
      );

      expect(runtime.runPhase).not.toHaveBeenCalled();
      expect(runtime.markPhaseSkipped).toHaveBeenCalledWith(
        "fiscalYear",
        "conditional",
        "Skipped because this turn is not a fiscal year boundary."
      );
      expect(phaseResults.fiscalYear).toEqual({ processed: false, newFiscalYear: null });
    });

    it("rolls FY1954 at the first post-founding October boundary", async () => {
      const phaseResults = {} as Record<string, unknown>;
      const runtime = {
        runPhase: vi.fn().mockResolvedValue({ processed: true }),
        markPhaseSkipped: vi.fn(),
      };

      await fiscalYearAdapter().execute(
        {
          db: {} as never,
          newTurn: 88,
          calendarTurn: 40,
          currentYear: 1953,
          phaseResults,
        } as never,
        runtime as never
      );

      expect(runtime.runPhase).toHaveBeenCalledWith("fiscalYear", expect.any(Function));
      expect(runtime.markPhaseSkipped).not.toHaveBeenCalled();
      expect(phaseResults.fiscalYear).toEqual({ processed: true, newFiscalYear: 1954 });
    });

    it("does not claim a failed fiscal phase was processed", async () => {
      const phaseResults = {} as Record<string, unknown>;
      const runtime = { runPhase: vi.fn().mockResolvedValue(null), markPhaseSkipped: vi.fn() };
      await fiscalYearAdapter().execute(
        {
          db: {} as never,
          newTurn: 40,
          calendarTurn: 40,
          currentYear: 1953,
          phaseResults,
        } as never,
        runtime as never
      );
      expect(phaseResults.fiscalYear).toEqual({ processed: false, newFiscalYear: 1954 });
    });

    it("preserves rollover timing in a world without a founding offset", async () => {
      const phaseResults = {} as Record<string, unknown>;
      const runtime = {
        runPhase: vi.fn().mockResolvedValue({ processed: true }),
        markPhaseSkipped: vi.fn(),
      };

      await fiscalYearAdapter().execute(
        {
          db: {} as never,
          newTurn: 40,
          calendarTurn: 40,
          currentYear: 2019,
          phaseResults,
        } as never,
        runtime as never
      );

      expect(phaseResults.fiscalYear).toEqual({ processed: true, newFiscalYear: 2020 });
    });
  });

  it("runs bankSolvencyTurn immediately after recomputeSharePrices", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(phaseIndex.get("bankSolvencyTurn"), "bankSolvencyTurn must be registered").not.toBe(
      undefined
    );
    expect(phaseIndex.get("bankSolvencyTurn")).toBe(
      (phaseIndex.get("recomputeSharePrices") ?? -1) + 1
    );
  });

  it("releases inactive-user shares before the corporation turn", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(
      phaseIndex.get("inactiveShareholderShareRelease"),
      "inactiveShareholderShareRelease must be registered"
    ).not.toBe(undefined);
    expect(phaseIndex.get("inactiveShareholderShareRelease") ?? -1).toBeLessThan(
      phaseIndex.get("corporationTurn") ?? -1
    );
  });

  it("registers NPP union behavior immediately after the union economy", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    const unionsTurn = phaseIndex.get("unionsTurn");
    const nppUnionBehavior = phaseIndex.get("nppUnionBehavior");

    expect(unionsTurn, "unionsTurn must be registered").not.toBeUndefined();
    expect(nppUnionBehavior, "nppUnionBehavior must be registered").not.toBeUndefined();
    expect(nppUnionBehavior).toBe((unionsTurn as number) + 1);
  });

  it("registers socialAxisDrift after billLifecycle (reads the statePolicies it writes)", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(phaseIndex.get("socialAxisDrift"), "socialAxisDrift must be registered").not.toBe(
      undefined
    );
    expect(phaseIndex.get("socialAxisDrift") ?? -1).toBeGreaterThan(
      phaseIndex.get("billLifecycle") ?? -1
    );
  });

  it("runs demographicFlows after metricEngine and before nationalMetrics", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(phaseIndex.get("demographicFlows")).toBeGreaterThan(
      phaseIndex.get("metricEngine") ?? -1
    );
    expect(phaseIndex.get("nationalMetrics")).toBeGreaterThan(
      phaseIndex.get("demographicFlows") ?? -1
    );
  });

  it("registers the ledger audit, portfolio snapshots and investor ranking after commit", () => {
    const reportingPhases = postLockReportingSteps.flatMap((step) => step.phases);
    expect(reportingPhases).toEqual(
      expect.arrayContaining([
        "ledgerReconcile",
        "portfolioSnapshot",
        "corpPortfolioSnapshot",
        "investorRankingSnapshot",
      ])
    );
    expect(postLockReportingSteps.findIndex((step) => step.key === "closingReports")).toBeLessThan(
      postLockReportingSteps.findIndex((step) => step.key === "ledgerReconcile")
    );
    expect(reportingPhases).not.toContain("ledgerBalanceSnapshot");
    expect(reportingPhases).toEqual(
      expect.arrayContaining([
        "economicVitalSigns",
        "stockExchangeSnapshot",
        "wealthListSnapshot",
        "metricHistory",
        "partyMemberCountReconcile",
        "topSectorsRecompute",
      ])
    );
  });

  it("runs approval and interest snapshots after the turn lock", async () => {
    const adapter = getTurnPhaseRegistry().find(
      (entry) => entry.key === "stateEffectsAndNationalAggregation"
    )!;
    const phases = ["approvalSnapshot", "interestRateSnapshot"];
    const runPhase = vi.fn(async () => null);
    vi.stubEnv("AHD_REGIONAL_BUDGET_EVERY_TURNS", "4");
    try {
      await adapter.execute(
        {
          db: {},
          newTurn: 6,
          currentYear: 2020,
          gameState: {},
          engine: resolveTurnEngine({}).engine,
          phaseResults: {},
          warnings: [],
        } as never,
        { runPhase, markPhaseSkipped: vi.fn().mockResolvedValue(undefined) } as never
      );
    } finally {
      vi.unstubAllEnvs();
    }

    expect(postLockReportingSteps[0]?.key).toBe("turnHealth");
    expect(postLockReportingSteps[1]?.key).toBe("resetMetricRefresh");
    expect(postLockReportingSteps[2]?.phases).toEqual(expect.arrayContaining(phases));
    for (const phase of phases) {
      expect(runPhase).not.toHaveBeenCalledWith(phase, expect.any(Function));
    }
  });

  it("starts index funds after forex while the state effects tail runs", async () => {
    const adapter = getTurnPhaseRegistry().find(
      (entry) => entry.key === "stateEffectsAndNationalAggregation"
    )!;
    const events: string[] = [];
    const runPhase = vi.fn(async (name: string) => {
      events.push(`start:${name}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
      events.push(`end:${name}`);
      return null;
    });
    await adapter.execute(
      {
        db: {},
        newTurn: 6,
        calendarTurn: 6,
        currentYear: 2020,
        gameState: { forexEnabled: true, startingYear: 2019 },
        engine: resolveTurnEngine({}).engine,
        phaseResults: {},
        warnings: [],
      } as never,
      { runPhase, markPhaseSkipped: vi.fn().mockResolvedValue(undefined) } as never
    );
    const at = (event: string) => events.indexOf(event);
    expect(at("end:policyEffects")).toBeLessThan(at("start:indexFunds"));
    expect(at("end:forexTurn")).toBeLessThan(at("start:indexFunds"));
    expect(at("start:indexFunds")).toBeLessThan(at("end:centralBankChairTurn"));
  });

  it("runs macroCountryTurn before commodityPrices so same-turn refreshes apply", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(phaseIndex.get("macroCountryTurn"), "macroCountryTurn must be registered").not.toBe(
      undefined
    );
    expect(phaseIndex.get("macroCountryTurn") ?? -1).toBeLessThan(
      phaseIndex.get("commodityPrices") ?? -1
    );
    expect(phaseIndex.get("macroCountryTurn") ?? -1).toBeGreaterThan(
      phaseIndex.get("prospectingResolution") ?? -1
    );
  });

  it("runs chair executive-removal after the chair turn and before chair selection", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));

    expect(phaseIndex.get("centralBankChairExecutiveRemoval")).toBeGreaterThan(
      phaseIndex.get("centralBankChairTurn") ?? -1
    );
    expect(phaseIndex.get("centralBankChairSelection")).toBeGreaterThan(
      phaseIndex.get("centralBankChairExecutiveRemoval") ?? -1
    );
  });

  // The canonical election-resolution sequence - documented in
  // `docs/design/elections.md` §Turn Processing Order and called out in
  // `turnPhaseRegistry.ts`: "Group 7 is strictly sequential. Reordering
  // any of these steps corrupts elections by dropping final-turn votes
  // or resolving offices from stale tallies."
  //
  // The invariant: candidates swept → primaries resolve → general votes
  // accumulate → timers advance → completed elections resolve.
  it("enforces the election-resolution ordering: sweep → primary → vote → timers → resolution", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    const indexOf = (phase: string) => {
      const i = phaseIndex.get(phase);
      expect(i, `phase '${phase}' must be registered`).not.toBeUndefined();
      return i as number;
    };

    const sweep = indexOf("candidatePartySweep");
    const primary = indexOf("primaryResolution");
    const vote = indexOf("voteAccumulation");
    const timers = indexOf("electionTimers");
    const resolution = indexOf("electionResolution");

    expect(sweep).toBeLessThan(primary);
    expect(primary).toBeLessThan(vote);
    expect(vote).toBeLessThan(timers);
    expect(timers).toBeLessThan(resolution);
  });

  it("sweeps lost leadership seats every turn, not only after a general election", async () => {
    // A seat can be given up at any time - a withdrawal, a resignation, a move
    // to another chamber. Gating the sweep on a general meant the only other
    // thing that would notice was a congress page GET, so a chair could stand
    // empty for hours until somebody happened to open the page.
    const registry = getTurnPhaseRegistry();
    const adapter = registry.find((a) => a.key === "electionResolutionAndGovernment");
    expect(adapter).toBeDefined();

    const calledPhases: string[] = [];
    const runPhase = vi.fn(async (name: string, _fn: () => unknown) => {
      calledPhases.push(name);
      // No general resolved this turn.
      return name === "electionResolution" ? 0 : undefined;
    });

    const context = {
      db: {} as never,
      gameNow: new Date(),
      newTurn: 2,
      phaseResults: {} as Record<string, unknown>,
    } as never;
    const runtime = { runPhase, markPhaseSkipped: vi.fn() } as never;

    await adapter!.execute(context, runtime);

    expect(calledPhases).toContain("leadershipVacate");
    // Still after resolution, so it reads settled seats rather than a chamber
    // mid-rewrite.
    expect(calledPhases.indexOf("electionResolution")).toBeLessThan(
      calledPhases.indexOf("leadershipVacate")
    );
  });

  it("electionResolutionAndGovernment adapter calls primaryResolution before voteAccumulation before electionTimers before electionResolution", async () => {
    const registry = getTurnPhaseRegistry();
    const adapter = registry.find((a) => a.key === "electionResolutionAndGovernment");
    expect(adapter).toBeDefined();

    const calledPhases: string[] = [];
    const runPhase = vi.fn(async (name: string, _fn: () => unknown) => {
      calledPhases.push(name);
      // Make generalResolved=0 so the conditional leadershipVacate path is
      // skipped - we don't need to assert anything about it here, just keep
      // the adapter happy.
      return name === "electionResolution" ? 0 : undefined;
    });

    const context = {
      db: {} as never,
      gameNow: new Date(),
      newTurn: 2,
      phaseResults: {} as Record<string, unknown>,
    } as never;
    const runtime = { runPhase, markPhaseSkipped: vi.fn() } as never;

    await adapter!.execute(context, runtime);

    const indexOf = (phase: string) => {
      const i = calledPhases.indexOf(phase);
      expect(i, `phase '${phase}' should have been invoked`).toBeGreaterThanOrEqual(0);
      return i;
    };

    expect(indexOf("candidatePartySweep")).toBeLessThan(indexOf("primaryResolution"));
    expect(indexOf("withdrawInactiveCandidates")).toBeLessThan(indexOf("primaryResolution"));
    expect(indexOf("primaryResolution")).toBeLessThan(indexOf("voteAccumulation"));
    expect(indexOf("voteAccumulation")).toBeLessThan(indexOf("electionTimers"));
    expect(indexOf("electionTimers")).toBeLessThan(indexOf("electionResolution"));
  });

  it("runs native1991 Assembly campaigns after seating and before generic election scheduling", async () => {
    const adapter = getTurnPhaseRegistry().find(
      (entry) => entry.key === "electionResolutionAndGovernment"
    )!;
    const called: string[] = [];
    const runtime = {
      runPhase: vi.fn(async (name: string) => {
        called.push(name);
        return name === "electionResolution" ? 0 : undefined;
      }),
      markPhaseSkipped: vi.fn(),
    };
    await adapter.execute(
      {
        db: {} as never,
        gameNow: new Date(1000),
        newTurn: 145,
        gameState: { preset: "1991-default" },
        phaseResults: {},
      } as never,
      runtime as never
    );
    expect(called.indexOf("russianAssemblyCampaigns")).toBeGreaterThan(
      called.indexOf("parliamentaryGovernmentFormation")
    );
    expect(called.indexOf("russianCouncilComposition")).toBeGreaterThan(
      called.indexOf("parliamentaryGovernmentFormation")
    );
    expect(called.indexOf("russianCouncilComposition")).toBeLessThan(
      called.indexOf("russianAssemblyCampaigns")
    );
    expect(TURN_PHASE_NAMES).toContain("russianCouncilComposition");
    expect(called.indexOf("russianAssemblyCampaigns")).toBeLessThan(
      called.indexOf("parliamentaryGovernmentPhases")
    );
    expect(called.indexOf("parliamentaryGovernmentConfidence")).toBeGreaterThan(
      called.indexOf("parliamentaryGovernmentPhases")
    );
    expect(called.indexOf("parliamentaryGovernmentConfidence")).toBeLessThan(
      called.indexOf("parliamentaryVacancyWatcher")
    );
    expect(TURN_PHASE_NAMES).toContain("russianAssemblyCampaigns");
    expect(TURN_PHASE_NAMES.indexOf("russianAssemblyCampaigns")).toBeLessThan(
      TURN_PHASE_NAMES.indexOf("perpetualElections")
    );
  });

  // Office-state docs are created only at bootstrap/reset, so a regional
  // executive seated for a region added later (e.g. the Ireland build-out)
  // never gets a `governorOfficeState` row - its office AP reads `?? 0` and
  // `governorAPRegen` has nothing to increment, freezing AP at 0 forever. The
  // fix runs the idempotent office-state seed each turn, BEFORE regen, so any
  // missing row is created (at cap) and then eligible for regen the same turn.
  it("seeds missing office-state docs before regenerating office AP", async () => {
    const adapter = getTurnPhaseRegistry().find((a) => a.key === "billsCampaignsAndActivity");
    expect(adapter).toBeDefined();

    const calledPhases: string[] = [];
    const runPhase = vi.fn(async (name: string, _fn: () => unknown) => {
      calledPhases.push(name);
      return undefined;
    });
    const markPhaseSkipped = vi.fn(async () => undefined);

    const context = {
      realNow: new Date(),
      gameNow: new Date(),
      newTurn: 2,
      // The dispatch reads the registered-country set (dissolved-country gate)
      // before fanning phases out; an empty read means "all static countries".
      db: {
        collection: () => ({ find: () => ({ toArray: async () => [] }) }),
      } as never,
      config: {} as never,
      gameState: { playerRandomEventsEnabled: false },
      phaseResults: {} as Record<string, unknown>,
    } as never;
    const runtime = { runPhase, markPhaseSkipped } as never;

    await adapter!.execute(context, runtime);

    const seedIdx = calledPhases.indexOf("officeStateSeed");
    const regenIdx = calledPhases.indexOf("governorAPRegen");
    expect(seedIdx, "officeStateSeed should be invoked").toBeGreaterThanOrEqual(0);
    expect(regenIdx, "governorAPRegen should be invoked").toBeGreaterThanOrEqual(0);
    expect(seedIdx).toBeLessThan(regenIdx);
  });

  it.each([
    { founding: undefined, turn: 11, paused: false },
    { founding: { active: true, startedTurn: 1 }, turn: 9, paused: true },
    { founding: { active: false, startedTurn: 1, completedTurn: 10 }, turn: 10, paused: true },
    { founding: { active: false, startedTurn: 1, completedTurn: 10 }, turn: 11, paused: false },
  ])(
    "gates crisis openings from the turn snapshot ($turn, $paused)",
    async ({ founding, turn, paused }) => {
      const context = {
        characters: [],
        config: { baseActionsPerTurn: 4 },
        engine: resolveTurnEngine({}).engine,
        realNow: new Date(),
        gameNow: new Date(),
        stateMap: new Map(),
        gameState: { preIteration: founding, forexEnabled: false },
        newTurn: turn,
        currentYear: 2027,
        db: { collection: () => ({ find: () => ({ toArray: async () => [] }) }) },
        phaseResults: {},
      } as never;
      const ranPhases: string[] = [];
      const runtime = {
        runPhase: vi.fn(async (name: string) => {
          ranPhases.push(name);
          return null;
        }),
        markPhaseSkipped: vi.fn(async () => undefined),
      };
      const adapters = getTurnPhaseRegistry();
      for (const key of ["resourceAndFinanceStart", "billsCampaignsAndActivity"]) {
        await adapters.find((adapter) => adapter.key === key)!.execute(context, runtime as never);
      }
      expect(ranPhases.includes("autoCrisisTurn")).toBe(!paused);
      expect(ranPhases).toContain("autoDisasterTurn");
      expect(ranPhases).toContain("worldEventsScheduler");
      expect(ranPhases).toContain("worldEventsMaintenance");
      expect(ranPhases).toContain("playerRandomEvents");
      expect(ranPhases).toContain("campaignTurn");
    }
  );

  // Fix 2: when an admin pauses corporation actions, the corporate turn phase
  // must not run - making the admin toggle's "corporate phases will be skipped
  // during turn processing" promise true. runPhase is a recording stub that does
  // NOT invoke the phase body, so this isolates the gate decision.
  describe("resourceAndFinanceStart - corporationTurn pause gate", () => {
    function makeContext(
      corporationActionsPaused: boolean,
      configOverrides: Record<string, unknown> = {},
      newTurn = 5
    ) {
      return {
        characters: [],
        config: { baseActionsPerTurn: 4, ...configOverrides },
        engine: resolveTurnEngine({}).engine,
        gameNow: new Date(),
        stateMap: new Map(),
        gameState: { corporationActionsPaused, forexEnabled: false },
        newTurn,
        db: {} as never,
        phaseResults: {} as Record<string, unknown>,
      } as never;
    }

    async function runGate(
      corporationActionsPaused: boolean,
      configOverrides: Record<string, unknown> = {},
      newTurn = 5
    ) {
      const adapter = getTurnPhaseRegistry().find((a) => a.key === "resourceAndFinanceStart");
      expect(adapter).toBeDefined();
      const ranPhases: string[] = [];
      const runPhase = vi.fn(async (name: string) => {
        ranPhases.push(name);
        return null;
      });
      const markPhaseSkipped = vi.fn(async () => undefined);
      const runtime = { runPhase, markPhaseSkipped } as never;
      await adapter!.execute(
        makeContext(corporationActionsPaused, configOverrides, newTurn),
        runtime
      );
      return { ranPhases, markPhaseSkipped };
    }

    it("runs corporationTurn and commodityPrices when corporation actions are NOT paused", async () => {
      const { ranPhases, markPhaseSkipped } = await runGate(false, {
        contractIssuanceEnabled: true,
      });
      expect(ranPhases).toContain("corporationTurn");
      expect(ranPhases).toContain("commodityPrices");
      expect(ranPhases).toContain("contractSettlement");
      expect(markPhaseSkipped).not.toHaveBeenCalledWith(
        "corporationTurn",
        expect.anything(),
        expect.anything()
      );
      expect(markPhaseSkipped).not.toHaveBeenCalledWith(
        "commodityPrices",
        expect.anything(),
        expect.anything()
      );
    });

    it("skips corporationTurn, commodityPrices, and contractSettlement with manualPause when paused", async () => {
      const { ranPhases, markPhaseSkipped } = await runGate(true, {
        contractIssuanceEnabled: true,
      });
      expect(ranPhases).not.toContain("corporationTurn");
      expect(ranPhases).not.toContain("commodityPrices");
      expect(ranPhases).not.toContain("contractSettlement");
      for (const phase of ["corporationTurn", "commodityPrices", "contractSettlement"]) {
        expect(markPhaseSkipped).toHaveBeenCalledWith(phase, "manualPause", expect.any(String));
      }
    });

    it("freezes corporate and commodity phases on a paused turn then resumes them cleanly on the next turn", async () => {
      const pausedTurn = await runGate(true, { contractIssuanceEnabled: true }, 5);
      for (const phase of ["corporationTurn", "commodityPrices", "contractSettlement"]) {
        expect(pausedTurn.ranPhases).not.toContain(phase);
        expect(pausedTurn.markPhaseSkipped).toHaveBeenCalledWith(
          phase,
          "manualPause",
          expect.any(String)
        );
      }

      const resumedTurn = await runGate(false, { contractIssuanceEnabled: true }, 6);
      for (const phase of ["corporationTurn", "commodityPrices", "contractSettlement"]) {
        expect(resumedTurn.ranPhases).toContain(phase);
        expect(resumedTurn.markPhaseSkipped).not.toHaveBeenCalledWith(
          phase,
          expect.anything(),
          expect.anything()
        );
      }
    });
    it("waits for funding siblings before exposing a failed market to recovery", async () => {
      const adapter = getTurnPhaseRegistry().find((a) => a.key === "resourceAndFinanceStart")!;
      let finish!: () => void;
      const funding = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const failure = new Error("market failed");
      const runtime = {
        runPhase: vi.fn(async (name: string) => {
          if (name === "fundGeneration") await funding;
          if (name === "corporationTurn") throw failure;
          return null;
        }),
      } as never;
      let settled = false;
      const running = adapter.execute(makeContext(false), runtime).finally(() => {
        settled = true;
      });
      const rejected = expect(running).rejects.toBe(failure);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      expect(settled).toBe(false);
      finish();
      await rejected;
    });
  });
});

describe("uk leadership challenges (#861) registration", () => {
  it("registers ukLeadershipChallenges immediately after ukJrSurpriseTurn", () => {
    const phaseIndex = new Map(TURN_PHASE_NAMES.map((name, index) => [name, index]));
    expect(phaseIndex.get("ukJrSurpriseTurn"), "ukJrSurpriseTurn must be registered").not.toBe(
      undefined
    );
    expect(
      phaseIndex.get("ukLeadershipChallenges"),
      "ukLeadershipChallenges must be registered"
    ).toBe((phaseIndex.get("ukJrSurpriseTurn") ?? -1) + 1);
  });

  it("billsCampaignsAndActivity invokes ukLeadershipChallenges after the confirmation lifecycles", async () => {
    const adapter = getTurnPhaseRegistry().find((a) => a.key === "billsCampaignsAndActivity");
    expect(adapter).toBeDefined();

    const calledPhases: string[] = [];
    const runPhase = vi.fn(async (name: string, _fn: () => unknown) => {
      calledPhases.push(name);
      return undefined;
    });
    const markPhaseSkipped = vi.fn(async () => undefined);

    const phaseResults = {} as Record<string, unknown>;
    const context = {
      realNow: new Date(),
      gameNow: new Date(),
      newTurn: 2,
      db: {
        collection: () => ({ find: () => ({ toArray: async () => [] }) }),
      } as never,
      config: {} as never,
      gameState: { playerRandomEventsEnabled: false },
      phaseResults,
    } as never;
    const runtime = { runPhase, markPhaseSkipped } as never;

    await adapter!.execute(context, runtime);

    const indexOf = (phase: string) => {
      const i = calledPhases.indexOf(phase);
      expect(i, `phase '${phase}' should have been invoked`).toBeGreaterThanOrEqual(0);
      return i;
    };

    // Appended last in the parallel confirmation group so the result-index
    // math above it is unchanged; the registry comment says as much. It is
    // not last overall: the adapter keeps running sequential phases
    // (socialAxisDrift first) after the parallel group settles.
    expect(indexOf("ukLeadershipChallenges")).toBeGreaterThan(indexOf("fomcNominations"));
    expect(indexOf("ukLeadershipChallenges")).toBeGreaterThan(indexOf("ukJrSurpriseTurn"));
    expect(indexOf("ukLeadershipChallenges")).toBe(indexOf("fomcNominations") + 1);
    // UK party conferences (#862) run immediately after the leadership phase.
    expect(indexOf("ukPartyConferences")).toBe(indexOf("ukLeadershipChallenges") + 1);
    expect(calledPhases[indexOf("ukPartyConferences") + 1]).toBe("resetLawEnactmentReconciliation");
    expect(calledPhases[indexOf("resetLawEnactmentReconciliation") + 1]).toBe("socialAxisDrift");
    // The recording stub returns undefined, so the adapter records the
    // documented zero default rather than leaving the key absent.
    expect(phaseResults.ukLeadershipChallenges).toEqual({
      expired: 0,
      resolved: 0,
      removed: 0,
    });
    expect(phaseResults.ukPartyConferences).toEqual({
      scheduled: 0,
      opened: 0,
      completed: 0,
      ratified: 0,
      expired: 0,
      payoffs: 0,
    });
  });
});

describe("settlement phase registration", () => {
  it("registers a settlement phase name immediately after alignment", async () => {
    const { BASE_TURN_PHASE_NAMES } = await import("./turnPhaseNames");
    // Widened to string[] deliberately: the array is `as const`, so indexOf on
    // a literal that is not yet a member is a typecheck error rather than the
    // runtime failure this test wants to show.
    const names: readonly string[] = BASE_TURN_PHASE_NAMES;
    const alignment = names.indexOf("alignment");
    const settlement = names.indexOf("settlement");
    expect(alignment).toBeGreaterThan(-1);
    expect(settlement).toBe(alignment + 1);
  });

  it("carries the settlement phase into the derived TURN_PHASE_NAMES list", () => {
    expect(TURN_PHASE_NAMES).toContain("settlement");
  });
});

// Phase overlaps that are safe because the paired phases touch disjoint state.
// The stub resolves every phase on a macrotask and records start/end events, so
// phases launched together record both starts before either end.
describe("independent phase overlaps", () => {
  function recordingRuntime(onPhase?: (name: string) => Promise<void> | void) {
    const events: string[] = [];
    const runPhase = vi.fn(async (name: string) => {
      events.push(`start:${name}`);
      await onPhase?.(name);
      await new Promise((resolve) => setTimeout(resolve, 0));
      events.push(`end:${name}`);
      return null;
    });
    const markPhaseSkipped = vi.fn(async () => undefined);
    const idx = (event: string) => {
      const i = events.indexOf(event);
      expect(i, `${event} must be recorded`).toBeGreaterThanOrEqual(0);
      return i;
    };
    return { runtime: { runPhase, markPhaseSkipped } as never, idx, runPhase };
  }

  function adapter(key: string) {
    const found = getTurnPhaseRegistry().find((a) => a.key === key);
    expect(found).toBeDefined();
    return found!;
  }

  it("runs caucusTax with treasuryTurn, and both before nppFundGeneration", async () => {
    let marketStarted!: () => void;
    const market = new Promise<void>((resolve) => {
      marketStarted = resolve;
    });
    const { runtime, idx } = recordingRuntime((name) => {
      if (name === "fundGeneration") return market;
      if (name === "corporationTurn") marketStarted();
    });
    const registry = getTurnPhaseRegistry();
    const resource = registry.find((phase) => phase.key === "resourceAndFinanceStart")!;
    const party = registry.find((phase) => phase.key === "demographicsAndPartySetup")!;
    const context = {
      characters: [],
      config: { baseActionsPerTurn: 4 },
      engine: resolveTurnEngine({}).engine,
      gameNow: new Date(),
      stateMap: new Map(),
      gameState: { corporationActionsPaused: false, forexEnabled: false },
      newTurn: 5,
      db: {} as never,
      phaseResults: {} as Record<string, unknown>,
      warnings: [],
    } as never;
    await resource.execute(context, runtime);
    await party.execute(context, runtime);

    expect(idx("start:treasuryTurn")).toBeLessThan(idx("end:caucusTax"));
    expect(idx("start:caucusTax")).toBeLessThan(idx("end:treasuryTurn"));
    expect(idx("end:actionRefresh")).toBeLessThan(idx("start:fundGeneration"));
    expect(idx("end:actionRefresh")).toBeLessThan(idx("start:corporationTurn"));
    expect(idx("start:corporationTurn")).toBeLessThan(idx("end:fundGeneration"));
    expect(idx("end:fundGeneration")).toBeLessThan(idx("start:caucusTax"));
    expect(idx("end:partyInfluenceTurn")).toBeLessThan(idx("start:caucusTax"));
    expect(idx("end:corporationTurn")).toBeLessThan(idx("start:treasuryTurn"));
    expect(idx("start:macroCountryTurn")).toBeLessThan(idx("end:bankingTurn"));
    for (const phase of [
      "departmentProgramSettlement",
      "savingsInterestTurn",
      "npcBankPolicyTurn",
    ]) {
      expect(idx(`start:${phase}`)).toBeLessThan(idx("end:treasuryTurn"));
      expect(idx(`end:${phase}`)).toBeLessThan(idx("start:bankingTurn"));
    }
    // Both $inc npps.funds: caucusTax must finish before nppFundGeneration.
    expect(idx("end:caucusTax")).toBeLessThan(idx("start:nppFundGeneration"));
    expect(idx("start:treasuryTurn")).toBeLessThan(idx("start:nppFundGeneration"));
    expect(idx("start:nppFundGeneration")).toBeLessThan(idx("end:bankingTurn"));
    expect(idx("end:nppFundGeneration")).toBeLessThan(idx("start:turnoutDecay"));
    expect(idx("start:turnoutDecay")).toBeLessThan(idx("end:bondTurn"));
  });

  it.each([
    { newTurn: 5, calendarTurn: 5, boundary: false },
    { newTurn: 5, calendarTurn: 40, boundary: true },
    { newTurn: 48, calendarTurn: 1, boundary: true },
  ])(
    "holds finance and political dependencies on turn $newTurn, calendar $calendarTurn",
    async ({ newTurn, calendarTurn, boundary }) => {
      const registry = getTurnPhaseRegistry();
      const resource = registry.find((phase) => phase.key === "resourceAndFinanceStart")!;
      const bills = registry.find((phase) => phase.key === "billsCampaignsAndActivity")!;
      const nominations = Promise.withResolvers<void>();
      const campaign = Promise.withResolvers<void>();
      const { runtime, idx } = recordingRuntime((name) => {
        if (!boundary && name === "bankingTurn") return nominations.promise;
        if (!boundary && name === "bondTurn") return campaign.promise;
        if (name === "cabinetNominations") nominations.resolve();
        if (name === "campaignTurn") campaign.resolve();
      });
      const context = {
        characters: [],
        config: { baseActionsPerTurn: 4, politicalMediaMarketEnabled: true },
        engine: resolveTurnEngine({}).engine,
        gameNow: new Date(),
        realNow: new Date(),
        stateMap: new Map(),
        gameState: { corporationActionsPaused: false, forexEnabled: false },
        newTurn,
        calendarTurn,
        currentYear: 1960,
        db: { collection: () => ({ find: () => ({ toArray: async () => [] }) }) },
        phaseResults: {},
        warnings: [],
      } as never;
      await resource.execute(context, runtime);
      await bills.execute(context, runtime);

      if (boundary) {
        expect(idx("end:nppUnionBehavior")).toBeLessThan(idx("start:decolonization"));
        expect(idx("end:decolonization")).toBeLessThan(idx("start:treasuryTurn"));
        expect(idx("end:bondTurn")).toBeLessThan(idx("start:campaignTurn"));
      } else {
        expect(idx("start:treasuryTurn")).toBeLessThan(idx("end:unionsTurn"));
        expect(idx("start:cabinetNominations")).toBeLessThan(idx("end:bankingTurn"));
        expect(idx("start:campaignTurn")).toBeLessThan(idx("end:bondTurn"));
      }
      for (const phase of [
        "billLifecycle",
        "countryBillLifecycle",
        "playerRandomEvents",
        "nppActionProcessing",
      ]) {
        expect(idx("end:bondTurn")).toBeLessThan(idx(`start:${phase}`));
      }
    }
  );

  it("overlaps the financial tail with party setup and executes setup once", async () => {
    const registry = getTurnPhaseRegistry();
    const tail = registry.find((phase) => phase.key === "financialTail")!;
    const party = registry.find((phase) => phase.key === "demographicsAndPartySetup")!;
    const { runtime, idx, runPhase } = recordingRuntime();
    const context = {
      stateMap: new Map(),
      newTurn: 5,
      gameNow: new Date(),
      realNow: new Date(),
      currentYear: 1960,
      db: {} as never,
      phaseResults: {} as Record<string, unknown>,
    } as never;
    await Promise.all([tail.execute(context, runtime), party.execute(context, runtime)]);
    expect(runPhase.mock.calls.filter(([name]) => name === "turnoutDecay")).toHaveLength(1);
    expect(idx("start:turnoutDecay")).toBeLessThan(idx("end:recomputeSharePrices"));
    expect(idx("start:recomputeSharePrices")).toBeLessThan(idx("end:turnoutDecay"));
    const count = runPhase.mock.calls.length;
    await party.execute(context, runtime);
    expect(runPhase).toHaveBeenCalledTimes(count);
  });

  it("runs nppBillSponsorship with generateChallengers, and both before nppBehavior", async () => {
    const { runtime, idx } = recordingRuntime();
    await adapter("demographicsAndPartySetup").execute(
      {
        stateMap: new Map(),
        newTurn: 5,
        gameNow: new Date(),
        realNow: new Date(),
        currentYear: 1960,
        db: {} as never,
        phaseResults: {} as Record<string, unknown>,
      } as never,
      runtime
    );

    expect(idx("start:generateChallengers")).toBeLessThan(idx("end:nppBillSponsorship"));
    expect(idx("start:nppBillSponsorship")).toBeLessThan(idx("end:generateChallengers"));
    expect(idx("end:governorLegislationQueue")).toBeLessThan(idx("start:nppBillSponsorship"));
    expect(idx("end:nppBillSponsorship")).toBeLessThan(idx("start:nppBehavior"));
    expect(idx("end:generateChallengers")).toBeLessThan(idx("start:nppBehavior"));
  });

  it("staggered party work keeps campaign decay on every turn", async () => {
    const party = adapter("demographicsAndPartySetup");
    for (const turn of [2, 3]) {
      const { runtime, runPhase } = recordingRuntime();
      await party.execute(
        {
          stateMap: new Map(),
          newTurn: turn,
          gameNow: new Date(),
          realNow: new Date(),
          currentYear: 1960,
          db: {},
          gameState: {},
          phaseResults: {},
        } as never,
        runtime
      );
      const names = runPhase.mock.calls.map(([name]) => name);
      expect(names).toContain("campaignBoostDecay");
      expect(names).toContain("supportDecay");
      expect(names.includes("partyTierTurn")).toBe(turn === 2);
      expect(names.includes("regDriftDecay")).toBe(turn === 3);
    }
  });

  it("de-barriers electionWork, intlOrgs, recomputeSharePrices, earlyStateEffects, and intel/subsidy", async () => {
    const registry = getTurnPhaseRegistry();
    const resource = registry.find((phase) => phase.key === "resourceAndFinanceStart")!;
    const tail = registry.find((phase) => phase.key === "financialTail")!;
    const party = registry.find((phase) => phase.key === "demographicsAndPartySetup")!;
    const bills = registry.find((phase) => phase.key === "billsCampaignsAndActivity")!;
    const election = registry.find((phase) => phase.key === "electionResolutionAndGovernment")!;
    const coverage = registry.find((phase) => phase.key === "electionCoverageAndSuccession")!;
    const stateEffects = registry.find(
      (phase) => phase.key === "stateEffectsAndNationalAggregation"
    )!;
    const contractExpiry = Promise.withResolvers<void>();
    const loc = Promise.withResolvers<void>();
    const billLifecycle = Promise.withResolvers<void>();
    const { runtime, idx, runPhase } = recordingRuntime((name) => {
      if (name === "governmentContractExpiry") return contractExpiry.promise;
      if (name === "lineOfCreditTurn") return loc.promise;
      if (name === "billLifecycle") return billLifecycle.promise;
      if (name === "voteAccumulation") {
        billLifecycle.resolve();
      }
      if (name === "recomputeSharePrices") {
        contractExpiry.resolve();
        loc.resolve();
      }
    });
    const context = {
      characters: [],
      config: { baseActionsPerTurn: 4, politicalMediaMarketEnabled: true },
      engine: resolveTurnEngine({}).engine,
      gameNow: new Date(),
      realNow: new Date(),
      stateMap: new Map(),
      gameState: { corporationActionsPaused: false, forexEnabled: false },
      newTurn: 5,
      calendarTurn: 5,
      currentYear: 1960,
      db: {
        collection: () => ({
          find: () => ({ toArray: async () => [] }),
          findOne: async () => null,
        }),
      },
      phaseResults: {},
      warnings: [],
    } as never;

    await resource.execute(context, runtime);
    await Promise.all([
      tail.execute(context, runtime),
      (async () => {
        await party.execute(context, runtime);
        await bills.execute(context, runtime);
        await election.execute(context, runtime);
        await coverage.execute(context, runtime);
      })(),
    ]);
    await stateEffects.execute(context, runtime);

    // 1. voteAccumulation starts after campaignTurn without waiting for billLifecycle.
    expect(idx("end:campaignTurn")).toBeLessThan(idx("start:voteAccumulation"));
    expect(idx("start:voteAccumulation")).toBeLessThan(idx("end:billLifecycle"));
    expect(idx("end:bondTurn")).toBeLessThan(idx("start:billLifecycle"));
    expect(idx("end:billLifecycle")).toBeLessThan(idx("start:politicalGroupsTurn"));

    // 2. internationalOrganizations starts right after bondTurn, before alignment -> settlement -> mutualDefence.
    expect(idx("end:bondTurn")).toBeLessThan(idx("start:internationalOrganizations"));
    expect(idx("start:internationalOrganizations")).toBeLessThan(idx("end:electionResolution"));
    expect(idx("end:internationalOrganizations")).toBeLessThan(idx("start:alignment"));
    expect(idx("end:alignment")).toBeLessThan(idx("start:settlement"));
    expect(idx("end:settlement")).toBeLessThan(idx("start:mutualDefence"));

    // 3. recomputeSharePrices starts before governmentContractExpiry & lineOfCreditTurn finish;
    //    bankSolvencyTurn waits for both recomputeSharePrices and lineOfCreditTurn.
    expect(idx("end:bondTurn")).toBeLessThan(idx("start:recomputeSharePrices"));
    expect(idx("end:defenceWindfallRecovery")).toBeLessThan(idx("start:recomputeSharePrices"));
    expect(idx("start:recomputeSharePrices")).toBeLessThan(idx("end:governmentContractExpiry"));
    expect(idx("start:recomputeSharePrices")).toBeLessThan(idx("end:lineOfCreditTurn"));
    expect(idx("end:recomputeSharePrices")).toBeLessThan(idx("start:bankSolvencyTurn"));
    expect(idx("end:lineOfCreditTurn")).toBeLessThan(idx("start:bankSolvencyTurn"));
    expect(idx("end:bankSolvencyTurn")).toBeLessThan(idx("start:bankSupervision"));

    // 4. Independent state effects start after corporationTurn; regional budgets wait on departmentProgramSettlement.
    expect(idx("end:corporationTurn")).toBeLessThan(idx("start:metricDecay"));
    expect(idx("end:departmentProgramSettlement")).toBeLessThan(
      idx("start:jpRegionalBudgetProcessing")
    );

    // 5. intelligenceTurn & subsidyBudget start before crisisTurn and run only once; policyEffects stays after ministerialOrders.
    expect(idx("end:bondTurn")).toBeLessThan(idx("start:intelligenceTurn"));
    expect(idx("start:intelligenceTurn")).toBeLessThan(idx("start:crisisTurn"));
    expect(idx("start:subsidyBudget")).toBeLessThan(idx("start:crisisTurn"));
    expect(idx("end:ministerialOrders")).toBeLessThan(idx("start:policyEffects"));
    expect(
      runPhase.mock.calls.filter(([name]) => name === "internationalOrganizations")
    ).toHaveLength(1);
    expect(runPhase.mock.calls.filter(([name]) => name === "recomputeSharePrices")).toHaveLength(1);
    expect(runPhase.mock.calls.filter(([name]) => name === "intelligenceTurn")).toHaveLength(1);
    expect(runPhase.mock.calls.filter(([name]) => name === "subsidyBudget")).toHaveLength(1);
  });
});
