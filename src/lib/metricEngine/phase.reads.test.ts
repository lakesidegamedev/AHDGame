import { describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { runMetricEngine } from "./phase";

describe("metric engine read scheduling", () => {
  it("shares projected scans and starts independent policy and health reads while macro rows load", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    memory.seed("gameState", [{ _id: "current", currentTurn: 5, preset: "2019-default" }]);
    const config = memory.seed("gameConfig", [{ _id: "default", privateBankingEnabled: true }]);
    const states = memory.seed("states", [
      { _id: "TX", countryId: "US", population: 1000, gdp: 1 },
    ]);
    const macroMetrics = memory.seed("macroMetrics", []);
    memory.seed("politicalMetrics", [{ _id: "TX", countryId: "US", values: {} }]);
    const configRead = vi.spyOn(config, "findOne");
    const scans = [
      vi.spyOn(states, "find"),
      vi.spyOn(memory.seed("federalBudget", []), "find"),
      vi.spyOn(memory.seed("stateBudgets", []), "find"),
      vi.spyOn(memory.seed("exchangeRates", []), "find"),
    ];
    const bankRead = vi.spyOn(memory.seed("bankFailurePoliticalEvents", []), "find");
    const employmentRead = vi.spyOn(memory.seed("statePolicies", []), "find");
    const competitionRead = vi.spyOn(memory.seed("parliamentSeatsHistory", []), "find");
    const startSession = vi.spyOn(db.client, "startSession");

    let releaseMacro = () => {};
    const macroGate = new Promise<void>((resolve) => {
      releaseMacro = resolve;
    });
    const findMacro = macroMetrics.find.bind(macroMetrics);
    vi.spyOn(macroMetrics, "find").mockImplementationOnce((filter) => {
      const cursor = findMacro(filter);
      const load = cursor.toArray;
      cursor.toArray = async () => {
        await macroGate;
        return load();
      };
      return cursor;
    });

    const running = runMetricEngine(db, 6);
    try {
      await vi.waitFor(() => {
        expect(bankRead).toHaveBeenCalledTimes(1);
        expect(employmentRead).toHaveBeenCalled();
        expect(competitionRead).toHaveBeenCalledTimes(1);
      });
      expect(startSession).not.toHaveBeenCalled();
    } finally {
      releaseMacro();
      await running;
    }

    expect(await running).toBe(1);
    expect(configRead).toHaveBeenCalledTimes(1);
    for (const scan of scans) {
      expect(
        scan.mock.calls.filter(([filter]) => Object.keys(filter ?? {}).length === 0)
      ).toHaveLength(1);
    }
  });
});
