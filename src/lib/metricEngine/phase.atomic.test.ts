import { afterEach, describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import * as evaluator from "./evaluate";
import { runMetricEngine } from "./phase";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("macro phase publication", () => {
  it("evaluates before opening a session and fences the prepared writes to their world", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const gameState = memory.seed("gameState", [
      { _id: "current", worldEpochId: "original", currentTurn: 5, preset: "2019-default" },
    ]);
    const states = memory.seed("states", [
      { _id: "TX", countryId: "US", population: 100000, gdp: 1000 },
    ]);
    const startSession = vi.spyOn(db.client, "startSession");
    const evaluateRegistry = evaluator.evaluateRegistry;
    vi.spyOn(evaluator, "evaluateRegistry").mockImplementationOnce((...args) => {
      expect(startSession).not.toHaveBeenCalled();
      gameState.docs[0].worldEpochId = "replacement";
      return evaluateRegistry(...args);
    });

    await expect(runMetricEngine(db, 6)).rejects.toThrow(
      "World changed before turn value settlement"
    );
    expect(states.docs[0].gdp).toBe(1000);
  });

  it("honors a turn-scoped publication receipt on retry", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const states = memory.seed("states", [{ _id: "TX", countryId: "US", gdp: 1000 }]);
    memory.seed("bankMoneyMoves", [
      {
        _id: "turn-value:legacy:macro-metric-engine:6",
        kind: "turn-value-settlement",
        phase: "macro-metric-engine",
        turn: 6,
        worldId: "legacy",
        status: "applied",
        result: 2,
      },
    ]);
    const evaluate = vi.spyOn(evaluator, "evaluateRegistry");
    expect(await runMetricEngine(db, 6)).toBe(2);
    expect(evaluate).not.toHaveBeenCalled();
    expect(states.docs[0].gdp).toBe(1000);
  });

  it.each([
    ["states", "bulkWrite"],
    ["conflictCapacityObligations", "updateMany"],
    ["federalBudget", "bulkWrite"],
  ] as const)(
    "rolls back publication on a %s write failure, then advances only once",
    async (collection, op) => {
      const { memory } = createTransactionalMemoryDb();
      memory.seed("gameState", [{ _id: "current", currentTurn: 5, preset: "2019-default" }]);
      memory.seed("gameConfig", [{ _id: "default" }]);
      memory.seed("states", [
        {
          _id: "TX",
          name: "Fixture",
          countryId: "US",
          population: 100000,
          workingAgePopulation: 70000,
          militaryServicePopulation: 0,
          gdp: 1000,
        },
      ]);
      memory.seed("macroMetrics", [
        {
          _id: "TX",
          countryId: "US",
          economic: {
            gdpGrowth: { value: 2 },
            sectorGrowth: { value: 2 },
            unemploymentRate: { value: 5 },
          },
        },
      ]);
      memory.seed("federalBudget", [
        {
          _id: "federal",
          countryId: "US",
          gdp: 1000000000,
          gdpSmoothed: 1000000000,
          lastDefaultTurn: 5,
          crisisChoice: "repudiate",
          priceIndex: 1,
          taxRates: { salesTax: 0 },
        },
      ]);
      const obligations = memory.seed("conflictCapacityObligations", [
        {
          _id: "repair",
          regionId: "TX",
          createdTurn: 2,
          repairTurns: 1,
          destroyedCapital: 10,
          status: "repairing",
        },
      ]);
      const docs = (name: string) => memory.collections.get(name)!.docs;
      const originalMacro = JSON.stringify(docs("macroMetrics"));
      const fault = withInjectedCrash(memory, {
        collection,
        op,
        onCall: 1,
        afterWrite: true,
      });
      await expect(runMetricEngine(fault.db, 6)).rejects.toThrow();
      expect(fault.crashed).toBe(true);
      expect(docs("states")[0].gdp).toBe(1000);
      expect(JSON.stringify(docs("macroMetrics"))).toBe(originalMacro);
      expect(docs("federalBudget")[0].gdpSmoothed).toBe(1000000000);
      expect(obligations.docs[0].status).toBe("repairing");
      expect(await runMetricEngine(fault.db, 6)).toBe(1);
      expect(obligations.docs[0].status).toBe("repaired");
      const snapshot = () =>
        JSON.stringify({
          states: docs("states"),
          macro: docs("macroMetrics"),
          budgets: docs("federalBudget"),
          obligations: obligations.docs,
        });
      const settled = snapshot();
      const evaluate = vi.spyOn(evaluator, "evaluateRegistry");
      expect(await runMetricEngine(fault.db, 6)).toBe(1);
      expect(evaluate).not.toHaveBeenCalled();
      expect(snapshot()).toBe(settled);
    }
  );

  it("settles a scheduled historical installment only once across a failed publication and retry", async () => {
    const worldEpochId = "historical-world";
    const { memory } = createTransactionalMemoryDb();
    memory.seed("gameState", [{ _id: "current", worldEpochId, currentTurn: 99 }]);
    memory.seed("gameConfig", [
      {
        _id: "default",
        historicalDefaultCatchup: {
          worldId: worldEpochId,
          firstTurn: 100,
          resolutions: [{ countryId: "US", defaultTurn: 50, choice: "repudiate" }],
        },
      },
    ]);
    const states = memory.seed("states", [
      { _id: "TX", countryId: "US", population: 100000, workingAgePopulation: 70000, gdp: 1000 },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        lastDefaultTurn: 50,
        crisisChoice: "repudiate",
        taxRates: { salesTax: 0 },
        priceIndex: 1,
      },
    ]);
    const fault = withInjectedCrash(memory, {
      collection: "federalBudget",
      op: "bulkWrite",
      onCall: 1,
      afterWrite: true,
    });

    await expect(runMetricEngine(fault.db, 100)).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(states.docs[0].gdp).toBe(1000);
    expect(await runMetricEngine(fault.db, 100)).toBe(1);
    const published = states.docs[0].gdp;
    expect(published).not.toBe(1000);
    expect(await runMetricEngine(fault.db, 100)).toBe(1);
    expect(states.docs[0].gdp).toBe(published);
  });
});
