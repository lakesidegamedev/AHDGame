import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { shouldRecoverCrashedTurn } from "@/lib/turn/processingLock";

const { calls, election, growth, inflation, forex, market } = vi.hoisted(() => {
  const calls: string[] = [];
  const step = (name: string) =>
    vi.fn(async () => {
      calls.push(name);
      return { ok: name };
    });
  return {
    calls,
    election: vi.fn(async () => {
      calls.push("election");
    }),
    growth: step("growth"),
    inflation: step("inflation"),
    forex: step("forex"),
    market: vi.fn(async () => {
      calls.push("market");
      return { corpsRepriced: 1, corpsSkipped: 0 };
    }),
  };
});
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/turn/primaryResolution", () => ({
  accumulateGeneralElectionVotes: election,
  recordPrimarySnapshots: vi.fn(),
}));
vi.mock("./growthHalfStep", () => ({ runGrowthHalfStep: growth }));
vi.mock("./inflationHalfStep", () => ({ runInflationHalfStep: inflation }));
vi.mock("./forexHalfStep", () => ({ runForexHalfStep: forex }));
vi.mock("@/lib/turn/corporation/recomputeSharePrices", () => ({
  recomputeSharePricesAfterBondTurn: market,
}));
vi.mock("@/lib/corporations/applyPriceMultipliers", () => ({
  applyPriceMultipliers: vi.fn().mockResolvedValue({ updated: 1, pulseCount: 0 }),
}));
vi.mock("@/lib/turn/stockExchangeSnapshot", () => ({
  generateStockExchangeSnapshots: vi.fn(),
}));

import { runHalfHourTick } from "./halfHourTick";
import { runMarketTick } from "./marketTick";
import { runElectionHalfTick } from "@/lib/elections/campaigns/electionHalfTick";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

function dbWith(state: Record<string, unknown>) {
  const db = createInMemoryDb();
  db.seed("gameState", [{ _id: "current", ...state }]);
  return db as unknown as Db;
}

describe("runHalfHourTick", () => {
  const now = new Date("2026-10-09T20:30:00Z");
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
  });

  it("admits only one half-hour tick for a world slot", async () => {
    const db = dbWith({ currentTurn: 56, isActive: true, worldEpochId: "world-a" });
    const results = await Promise.all([runHalfHourTick(now, db), runHalfHourTick(now, db)]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await runHalfHourTick(new Date(now.getTime() + 1_000), db)).toBeNull();
    expect(growth).toHaveBeenCalledOnce();
  });

  it("holds the shared lock during macro writes and admits both children under its holder", async () => {
    const db = dbWith({ currentTurn: 56, isActive: true, resetWorldId: "world-a" });
    const state = gameStateCollection(db);
    growth.mockImplementationOnce(async () => {
      const current = await state.findOne({ _id: "current" });
      expect(current).toMatchObject({ isProcessing: true, processingKind: "subhour" });
      expect(
        shouldRecoverCrashedTurn(
          {
            ...current!,
            processingAbandonedAt: now,
            processingPhase: "growth",
            processingTargetTurn: 57,
          },
          now
        )
      ).toBe(false);
      expect(await runMarketTick(now, db)).toBeNull();
      expect(await runElectionHalfTick(now, db)).toBeNull();
      return { ok: "growth" };
    });

    expect(await runHalfHourTick(now, db)).toMatchObject({
      steps: { growth: { ok: "growth" } },
      electionTurn: 57,
      market: { turn: 56 },
    });
    expect(election).toHaveBeenCalledWith(now, 57, undefined, { slice: "early", db });
    expect(market).toHaveBeenCalledWith(56, db, { intraHour: true });
    expect(await state.findOne({ _id: "current" })).toMatchObject({
      isProcessing: false,
      processingKind: null,
      lastMarketTickAt: now,
    });
  });

  it("rejects a backup decision made against a previous turn or world", async () => {
    const db = dbWith({ currentTurn: 56, isActive: true, worldEpochId: "world-b" });
    expect(await runHalfHourTick(now, db, { currentTurn: 56, worldEpochId: "world-a" })).toBeNull();
    expect(await runHalfHourTick(now, db, { currentTurn: 55, worldEpochId: "world-b" })).toBeNull();
    expect(growth).not.toHaveBeenCalled();
  });

  it("runs elections, growth, inflation, exchange rates, then markets, for the coming turn", async () => {
    const db = dbWith({ currentTurn: 56, isActive: true, isProcessing: false });
    const result = await runHalfHourTick(now, db);
    expect(calls).toEqual(["election", "growth", "inflation", "forex", "market"]);
    expect(growth).toHaveBeenCalledWith(db, 57, now);
    expect(result).toMatchObject({ turn: 57, electionTurn: 57, market: { turn: 56 } });
  });

  it("still refreshes macro and markets when election accumulation fails", async () => {
    election.mockRejectedValueOnce(new Error("tally revision conflict"));
    const result = await runHalfHourTick(now, dbWith({ currentTurn: 56, isActive: true }));
    expect(result?.electionTurn).toBeNull();
    expect(result?.steps.elections).toEqual({ error: "tally revision conflict" });
    expect(calls).toEqual(["growth", "inflation", "forex", "market"]);
  });

  it("keeps going when one macro step fails; the turn absorbs it", async () => {
    inflation.mockRejectedValueOnce(new Error("boom"));
    const result = await runHalfHourTick(now, dbWith({ currentTurn: 56, isActive: true }));
    expect(result?.steps.inflation).toEqual({ error: "boom" });
    expect(calls).toEqual(["election", "growth", "forex", "market"]);
  });

  it.each([
    ["inactive", { currentTurn: 56, isActive: false }],
    ["turn running", { currentTurn: 56, isActive: true, isProcessing: true }],
    ["turn awaiting resume", { currentTurn: 56, isActive: true, processingTargetTurn: 57 }],
    ["reset admitted", { currentTurn: 56, isActive: true, resetAdmissionId: "reset-a" }],
    ["fast mode", { currentTurn: 56, isActive: true, fastMode: true }],
  ])("does nothing when %s", async (_label, state) => {
    expect(await runHalfHourTick(now, dbWith(state))).toBeNull();
    expect(calls).toEqual([]);
  });
});
