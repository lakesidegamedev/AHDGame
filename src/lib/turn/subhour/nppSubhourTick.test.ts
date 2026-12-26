import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { TurnExecutionContext, TurnPhaseRuntime } from "@/simulation/engine/types";
import { runNppPhaseWithHourlyFallback, runNppSubhourTick } from "./nppSubhourTick";

const mocks = vi.hoisted(() => ({
  attacks: vi.fn().mockResolvedValue(1),
  unions: vi.fn().mockResolvedValue({ contractsSigned: 1 }),
  loadContext: vi.fn().mockResolvedValue({}),
  sponsor: vi.fn().mockResolvedValue(0),
  behavior: vi.fn().mockResolvedValue({ entered: 1 }),
  actions: vi.fn().mockResolvedValue({ actionsExecuted: 1 }),
  supply: vi.fn().mockResolvedValue({ accepted: 1, cancelled: 0, proposed: 0 }),
  decisions: vi.fn().mockResolvedValue({ completed: true, corporations: 2, sectors: 1 }),
  ventureStarts: vi.fn().mockResolvedValue({ started: 0 }),
  ceo: vi.fn().mockResolvedValue({ completed: true }),
  equity: vi.fn().mockResolvedValue({ quotePairs: 1, depthAnchor: 10 }),
  stale: vi.fn().mockResolvedValue(undefined),
  worldEventsMaintenance: vi.fn().mockResolvedValue(0),
  challengers: vi.fn().mockResolvedValue(2),
  renewal: vi.fn().mockResolvedValue({ countries: 0 }),
  fundInvesting: vi.fn().mockResolvedValue({ nppsProcessed: 1, totalInvested: 10, errors: [] }),
  autoDisaster: vi.fn().mockResolvedValue(undefined),
  autoCrisis: vi.fn().mockResolvedValue(undefined),
  prospecting: vi.fn().mockResolvedValue(0),
  treasury: vi.fn().mockResolvedValue(0),
  capitalActions: vi.fn().mockResolvedValue({
    workingCapitalLoans: 0,
    ordinaryBonds: 0,
    sectorAcquisitions: 0,
    shareBuybacks: 0,
    shareIssues: 0,
  }),
  singleplayer: vi.fn().mockReturnValue(false),
}));

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/singleplayer", () => ({ isSingleplayer: mocks.singleplayer }));
vi.mock("@/lib/turn/nppCorporateAttacks", () => ({ runNppCorporateAttacks: mocks.attacks }));
vi.mock("@/lib/turn/autoDisasterTurn", () => ({ processAutoDisasterTurn: mocks.autoDisaster }));
vi.mock("@/lib/turn/autoCrisisTurn", () => ({ processAutoCrisisTurn: mocks.autoCrisis }));
vi.mock("@/lib/turn/unions/nppUnionBehavior", () => ({ processNppUnionBehavior: mocks.unions }));
vi.mock("@/lib/turn/npp/context", () => ({ loadNPPContext: mocks.loadContext }));
vi.mock("@/lib/turn/npp/billSponsorship", () => ({ processNppBillSponsorship: mocks.sponsor }));
vi.mock("@/lib/turn/nppBehavior", () => ({ processNPPTurn: mocks.behavior }));
vi.mock("@/lib/turn/nppActionProcessing", () => ({ processNppActions: mocks.actions }));
vi.mock("@/lib/turn/npp/nppSupplyAgreements", () => ({ processNppSupplyAgreements: mocks.supply }));
vi.mock("@/lib/turn/corporation/corporationTurnSideEffects", () => ({
  runNppCorporationDecisionsSubhour: mocks.decisions,
  runNppVentureStartsSubhour: mocks.ventureStarts,
}));
vi.mock("@/lib/turn/corporation/nppCeoPay", () => ({ runNppCeoCareerSubhour: mocks.ceo }));
vi.mock("@/lib/turn/npp/nppProspecting", () => ({ processNppProspecting: mocks.prospecting }));
vi.mock("@/lib/turn/npp/nppCorpTreasury", () => ({ processNppCorpTreasury: mocks.treasury }));
vi.mock("@/lib/turn/npp/nppCapitalActionsPass", () => ({
  processNppCapitalActions: mocks.capitalActions,
}));
vi.mock("@/lib/indexFunds/fundCron", () => ({
  runEquityLiquiditySubhour: mocks.equity,
  runNppFundInvestingSubhour: mocks.fundInvesting,
}));
vi.mock("@/lib/elections/scheduling", () => ({ cleanupStaleElectionCandidates: mocks.stale }));
vi.mock("@/lib/events/substrate/countryModifiers", () => ({
  sweepExpiredCountryModifiers: mocks.worldEventsMaintenance,
}));
vi.mock("@/lib/turn/npp/challengerSupply", () => ({
  processChallengerGeneration: mocks.challengers,
}));
vi.mock("@/lib/parties/partyRenewal", () => ({ processPartyRenewal: mocks.renewal }));

const now = new Date("2026-10-09T20:19:00Z");

function world(fields: Record<string, unknown> = {}, config: Record<string, unknown> = {}) {
  const memory = createInMemoryDb();
  memory.seed("gameState", [
    { _id: "current", currentTurn: 56, isActive: true, startingYear: 1991, ...fields },
  ]);
  memory.seed("gameConfig", [{ _id: "default", ...config }]);
  return {
    db: memory as unknown as Db,
    state: () => memory.collection("gameState").findOne({ _id: "current" }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.singleplayer.mockReturnValue(false);
});

describe("NPP sub-hour ticks", () => {
  it("atomically admits one concurrent tick and stamps each phase for the upcoming turn", async () => {
    const { db, state } = world();
    const results = await Promise.all([
      runNppSubhourTick("groupA", now, db),
      runNppSubhourTick("groupA", now, db),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)).toMatchObject({ turn: 57 });
    expect(mocks.attacks).toHaveBeenCalledExactlyOnceWith(db, 57, now);
    expect(mocks.unions).toHaveBeenCalledExactlyOnceWith(db, 57);
    expect(mocks.sponsor).not.toHaveBeenCalled();
    expect(await runNppSubhourTick("groupA", now, db)).toBeNull();
    expect(await state()).toMatchObject({
      isProcessing: false,
      subhourNppTurns: {
        attempted: { groupA: 57 },
        completed: { nppCorporateAttacks: 57, nppUnionBehavior: 57 },
      },
    });
  });

  it("keeps earlier completions and leaves failed and later phases for the hourly turn", async () => {
    const { db, state } = world();
    mocks.behavior.mockRejectedValueOnce(new Error("vote failed"));

    const result = await runNppSubhourTick("groupB", now, db);
    expect(result?.steps).toEqual({
      nppCorporateAttacks: { attacks: 1 },
      nppUnionBehavior: { contractsSigned: 1 },
      generateChallengers: { generated: 2 },
      nppBillSponsorship: { billsProposed: 0 },
      nppBehavior: { error: "vote failed" },
    });
    expect(mocks.behavior).toHaveBeenCalledWith(now, {
      billDeadlineNow: now,
      currentTurn: 57,
      currentYear: 1992,
    });
    expect(mocks.actions).not.toHaveBeenCalled();
    expect(await runNppSubhourTick("groupB", now, db)).toBeNull();
    expect(await state()).toMatchObject({
      isProcessing: false,
      subhourNppTurns: {
        attempted: { groupA: 57, groupB: 57 },
        completed: { nppCorporateAttacks: 57, nppUnionBehavior: 57, nppBillSponsorship: 57 },
      },
    });

    const context = {
      newTurn: 57,
      gameState: await state(),
    } as never as Pick<TurnExecutionContext, "newTurn" | "gameState" | "config">;
    const runPhase = vi.fn(async (_phase, run: () => Promise<object>) => run());
    const markPhaseSkipped = vi.fn();
    const runtime = { runPhase, markPhaseSkipped } as unknown as TurnPhaseRuntime;
    const work = vi.fn().mockResolvedValue({});

    await runNppPhaseWithHourlyFallback(context, runtime, "nppBillSponsorship", work);
    expect(markPhaseSkipped).toHaveBeenCalledExactlyOnceWith(
      "nppBillSponsorship",
      "conditional",
      "handled in sub-hour tick"
    );
    expect(work).not.toHaveBeenCalled();

    await runNppPhaseWithHourlyFallback(context, runtime, "nppBehavior", work);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("runs sponsorship before voting and actions when Group B completes", async () => {
    const { db, state } = world();
    await runNppSubhourTick("groupB", now, db);
    expect(mocks.challengers).toHaveBeenCalledBefore(mocks.behavior);
    expect(mocks.sponsor).toHaveBeenCalledBefore(mocks.behavior);
    expect(mocks.behavior).toHaveBeenCalledBefore(mocks.actions);
    expect(mocks.behavior).toHaveBeenCalledBefore(mocks.renewal);
    expect(await state()).toMatchObject({
      subhourNppTurns: {
        completed: { nppBillSponsorship: 57, nppBehavior: 57, nppActionProcessing: 57 },
      },
    });
  });

  it("stamps post-turn work and leaves failed steps for the hourly fallback", async () => {
    const { db, state } = world();
    mocks.ceo.mockRejectedValueOnce(new Error("career failed"));
    const tick = await runNppSubhourTick("postTurn", now, db);
    expect(tick?.steps).toMatchObject({
      nppCorpDecisions: { completed: true, corporations: 2, sectors: 1 },
      nppSupplyAgreements: { accepted: 1 },
      nppCeoCareerPasses: { error: "career failed" },
      nppProspecting: { launched: 0 },
      nppCorpTreasury: { actions: 0 },
      nppCapitalActions: {
        workingCapitalLoans: 0,
        ordinaryBonds: 0,
        sectorAcquisitions: 0,
        shareBuybacks: 0,
        shareIssues: 0,
      },
      nppVentureStarts: { started: 0 },
      equityLiquidity: { quotePairs: 1 },
      staleCandidateCleanup: { completed: true },
      worldEventsMaintenance: { expiredModifiers: 0 },
    });
    expect((await state())?.subhourNppTurns).toMatchObject({
      completed: {
        nppCorpDecisions: 57,
        nppSupplyAgreements: 57,
        nppProspecting: 57,
        nppCorpTreasury: 57,
        nppCapitalActions: 57,
        nppVentureStarts: 57,
        equityLiquidity: 57,
        staleCandidateCleanup: 57,
        worldEventsMaintenance: 57,
      },
    });
    expect(mocks.decisions).toHaveBeenCalledExactlyOnceWith(db, 57, now, undefined);
    expect(mocks.prospecting).toHaveBeenCalledExactlyOnceWith(db, 57, now, {
      prospectingEnabled: false,
    });
    expect(mocks.treasury).toHaveBeenCalledExactlyOnceWith(db, 57, now, {
      exchangeRates: expect.any(Map),
      ledgerShadow: false,
    });
    expect(mocks.capitalActions).toHaveBeenCalledExactlyOnceWith(db, 57, now, {
      exchangeRates: expect.any(Map),
    });
    expect(mocks.ventureStarts).toHaveBeenCalledExactlyOnceWith(db, 57);
    expect(mocks.worldEventsMaintenance).toHaveBeenCalledExactlyOnceWith(db, 57);
  });

  it("claims post-turn decisions only once and skips their hourly phase after completion", async () => {
    const { db, state } = world();
    await Promise.all([
      runNppSubhourTick("postTurn", now, db),
      runNppSubhourTick("postTurn", now, db),
    ]);
    expect(mocks.decisions).toHaveBeenCalledTimes(1);
    expect(await runNppSubhourTick("postTurn", now, db)).toBeNull();
    const context = {
      newTurn: 57,
      gameState: await state(),
      config: null,
    } as unknown as Pick<TurnExecutionContext, "newTurn" | "gameState" | "config">;
    const work = vi.fn().mockResolvedValue({});
    const runtime = {
      runPhase: vi.fn(async (_phase, run: () => Promise<object>) => run()),
      markPhaseSkipped: vi.fn(),
    } as never as TurnPhaseRuntime;
    await runNppPhaseWithHourlyFallback(context, runtime, "nppCorpDecisions", work);
    expect(work).not.toHaveBeenCalled();
    expect(runtime.markPhaseSkipped).toHaveBeenCalledWith(
      "nppCorpDecisions",
      "conditional",
      "handled in sub-hour tick"
    );
  });

  it("leaves deferred post-turn decisions for the hourly fallback", async () => {
    mocks.decisions.mockResolvedValueOnce({ completed: false, corporations: 0, sectors: 0 });
    const { db, state } = world();
    await runNppSubhourTick("postTurn", now, db);
    expect(await state()).not.toMatchObject({
      subhourNppTurns: { completed: { nppCorpDecisions: 57 } },
    });
    const context = {
      newTurn: 57,
      gameState: await state(),
      config: null,
    } as never as Pick<TurnExecutionContext, "newTurn" | "gameState" | "config">;
    const work = vi.fn().mockResolvedValue({});
    const runtime = {
      runPhase: vi.fn(async (_phase, run: () => Promise<object>) => run()),
      markPhaseSkipped: vi.fn(),
    } as never as TurnPhaseRuntime;
    await runNppPhaseWithHourlyFallback(context, runtime, "nppCorpDecisions", work);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("stamps the NPP fund cohort in the pre-turn slot", async () => {
    const { db, state } = world();
    await runNppSubhourTick("preTurn", now, db);
    expect(mocks.fundInvesting).toHaveBeenCalledExactlyOnceWith(db, 57);
    expect(mocks.autoDisaster).toHaveBeenCalledWith(
      db,
      57,
      expect.objectContaining({ startingYear: 1991 })
    );
    expect(mocks.autoCrisis).toHaveBeenCalledExactlyOnceWith(db, 57, expect.any(Object));
    expect((await state())?.subhourNppTurns).toMatchObject({
      completed: { autoDisasterTurn: 57, autoCrisisTurn: 57, nppFundInvesting: 57 },
    });
  });

  it("keeps disaster and crisis spawners paused with corporation actions", async () => {
    const { db, state } = world({ corporationActionsPaused: true });
    await runNppSubhourTick("preTurn", now, db);
    expect(mocks.autoDisaster).not.toHaveBeenCalled();
    expect(mocks.autoCrisis).not.toHaveBeenCalled();
    expect((await state())?.subhourNppTurns).toMatchObject({
      completed: { nppFundInvesting: 57 },
    });
  });

  it("suppresses a founding crisis opening but still advances disaster upkeep", async () => {
    const { db, state } = world({ preIteration: { active: true } });
    await runNppSubhourTick("preTurn", now, db);
    expect(mocks.autoDisaster).toHaveBeenCalledWith(
      db,
      57,
      expect.objectContaining({ autoCrisisPaused: true })
    );
    expect(mocks.autoCrisis).not.toHaveBeenCalled();
    expect((await state())?.subhourNppTurns).toMatchObject({
      completed: { autoDisasterTurn: 57, nppFundInvesting: 57 },
    });
  });

  it("catches up only unfinished Group A phases before Group B", async () => {
    const { db, state } = world({
      subhourNppTurns: {
        attempted: { groupA: 57 },
        completed: { nppCorporateAttacks: 57 },
      },
    });
    await runNppSubhourTick("groupB", now, db);
    expect(mocks.attacks).not.toHaveBeenCalled();
    expect(mocks.unions).toHaveBeenCalledExactlyOnceWith(db, 57);
    expect(mocks.unions).toHaveBeenCalledBefore(mocks.sponsor);
    expect(await state()).toMatchObject({
      subhourNppTurns: {
        completed: { nppCorporateAttacks: 57, nppUnionBehavior: 57 },
      },
    });
  });

  it("does not repeat Group A after its tick completed", async () => {
    const { db } = world();
    await runNppSubhourTick("groupA", now, db);
    await runNppSubhourTick("groupB", now, db);
    expect(mocks.attacks).toHaveBeenCalledTimes(1);
    expect(mocks.unions).toHaveBeenCalledTimes(1);
    expect(mocks.sponsor).toHaveBeenCalledTimes(1);
  });

  it("runs Group B when a Group A catch-up phase fails", async () => {
    const { db, state } = world();
    mocks.attacks.mockRejectedValueOnce(new Error("attack failed"));
    const result = await runNppSubhourTick("groupB", now, db);
    expect(result?.steps.nppCorporateAttacks).toEqual({ error: "attack failed" });
    expect(mocks.unions).toHaveBeenCalledExactlyOnceWith(db, 57);
    expect(mocks.sponsor).toHaveBeenCalledExactlyOnceWith({});
    expect(await state()).toMatchObject({
      subhourNppTurns: {
        completed: {
          nppUnionBehavior: 57,
          nppBillSponsorship: 57,
          nppBehavior: 57,
          nppActionProcessing: 57,
        },
      },
    });
  });

  it("runs union behavior when Group A attacks fail", async () => {
    const { db, state } = world();
    mocks.attacks.mockRejectedValueOnce(new Error("attack failed"));
    const result = await runNppSubhourTick("groupA", now, db);
    expect(result?.steps).toMatchObject({
      nppCorporateAttacks: { error: "attack failed" },
      nppUnionBehavior: { contractsSigned: 1 },
    });
    expect(mocks.unions).toHaveBeenCalledExactlyOnceWith(db, 57);
    expect(await state()).toMatchObject({
      subhourNppTurns: { completed: { nppUnionBehavior: 57 } },
    });
  });

  it("keeps paused corporate attacks out of Group B catch-up", async () => {
    const { db, state } = world({ corporationActionsPaused: true });
    await runNppSubhourTick("groupB", now, db);
    expect(mocks.attacks).not.toHaveBeenCalled();
    expect(mocks.unions).toHaveBeenCalledTimes(1);
    expect(await state()).toMatchObject({
      subhourNppTurns: { completed: { nppUnionBehavior: 57 } },
    });
  });

  it.each([
    ["inactive", { isActive: false }],
    ["processing", { isProcessing: true }],
    ["fast mode", { fastMode: true }],
    ["reset admitted", { resetAdmissionId: "reset" }],
  ])("does not claim the tick when %s", async (_label, fields) => {
    const { db } = world(fields);
    expect(await runNppSubhourTick("groupA", now, db)).toBeNull();
    expect(mocks.attacks).not.toHaveBeenCalled();
  });

  it("keeps paused corporate attacks out of the tick", async () => {
    const { db, state } = world({ corporationActionsPaused: true });
    await runNppSubhourTick("groupA", now, db);
    expect(mocks.attacks).not.toHaveBeenCalled();
    expect((await state())?.subhourNppTurns).toEqual({
      attempted: { groupA: 57 },
      completed: { nppUnionBehavior: 57 },
    });
  });

  it("leaves all phases to sim sandboxes and local singleplayer", async () => {
    expect(await runNppSubhourTick("groupA", now, world({}, { simSandbox: true }).db)).toBeNull();
    expect(await runNppSubhourTick("groupB", now, world({}, { simSandbox: true }).db)).toBeNull();
    mocks.singleplayer.mockReturnValue(true);
    expect(await runNppSubhourTick("groupA", now, world().db)).toBeNull();
    expect(await runNppSubhourTick("groupB", now, world().db)).toBeNull();
    expect(mocks.attacks).not.toHaveBeenCalled();
  });

  it("uses the hourly phase in fast mode, sim sandboxes, and singleplayer despite a stamp", async () => {
    const { state } = world({ subhourNppTurns: { completed: { nppCorporateAttacks: 57 } } });
    const live = {
      newTurn: 57,
      gameState: await state(),
      config: null,
    } as unknown as Pick<TurnExecutionContext, "newTurn" | "gameState" | "config">;
    const runPhase = vi.fn(async (_phase, run: () => Promise<object>) => run());
    const markPhaseSkipped = vi.fn();
    const runtime = { runPhase, markPhaseSkipped } as unknown as TurnPhaseRuntime;
    const work = vi.fn().mockResolvedValue({});

    await runNppPhaseWithHourlyFallback(
      { ...live, gameState: { ...live.gameState, fastMode: true } },
      runtime,
      "nppCorporateAttacks",
      work
    );
    await runNppPhaseWithHourlyFallback(
      { ...live, config: { simSandbox: true } as TurnExecutionContext["config"] },
      runtime,
      "nppCorporateAttacks",
      work
    );
    mocks.singleplayer.mockReturnValue(true);
    await runNppPhaseWithHourlyFallback(live, runtime, "nppCorporateAttacks", work);

    expect(work).toHaveBeenCalledTimes(3);
    expect(markPhaseSkipped).not.toHaveBeenCalled();
  });
  it("retries incomplete post-turn decisions once, skipping phases already stamped", async () => {
    const { db, state } = world();
    mocks.decisions
      .mockResolvedValueOnce({ completed: false, corporations: 0, sectors: 0 })
      .mockResolvedValueOnce({ completed: true, corporations: 2, sectors: 1 });
    const first = await runNppSubhourTick("postTurn", now, db);
    expect(first?.steps.nppCorpDecisions).toEqual({
      completed: false,
      corporations: 0,
      sectors: 0,
    });
    expect(mocks.supply).toHaveBeenCalledTimes(1);
    const second = await runNppSubhourTick("postTurn", now, db);
    expect(second?.steps.nppCorpDecisions).toEqual({
      completed: true,
      corporations: 2,
      sectors: 1,
    });
    expect(mocks.decisions).toHaveBeenCalledTimes(2);
    expect(mocks.supply).toHaveBeenCalledTimes(1);
    expect(await state()).toMatchObject({
      isProcessing: false,
      subhourNppTurns: {
        attempted: { postTurn: 57 },
        retryAttempted: { postTurn: 57 },
        completed: { nppCorpDecisions: 57, nppSupplyAgreements: 57 },
      },
    });
    expect(await runNppSubhourTick("postTurn", now, db)).toBeNull();
  });
});
