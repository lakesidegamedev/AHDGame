import { describe, expect, it } from "vitest";
import {
  expansionFunds,
  expansionWorth,
  lastingShortage,
  plantsForShortage,
  turnsToAfford,
} from "./expansion";

describe("expansion", () => {
  it("ignores a tiny shortage however extreme its ratio", () => {
    // 3 wanted, 1 made: three times oversubscribed, and two units.
    expect(plantsForShortage(2, 100)).toBe(0);
    expect(plantsForShortage(150, 100)).toBe(1);
    expect(plantsForShortage(1000, 100)).toBe(5);
  });

  it("waits for a shortage to last before building for it", () => {
    expect(lastingShortage(500, undefined)).toBe(0);
    expect(lastingShortage(500, 0)).toBe(0);
    expect(lastingShortage(500, 120)).toBe(120);
    expect(lastingShortage(null, 120)).toBe(0);
  });

  it("ranks by money, so a big mild shortage beats a tiny desperate one", () => {
    const worth = (missingUnits: number, salesPerUnit: number) =>
      expansionWorth({
        focus: "shortage",
        orderUnits: 100,
        missingUnits,
        salesPerUnit,
        profitPerUnit: 1,
      });
    expect(worth(5000, 10)).toBeGreaterThan(worth(120, 30));
  });

  it("counts only profit on units the market still wants", () => {
    const base = { focus: "profit" as const, salesPerUnit: 10, profitPerUnit: 2 };
    expect(expansionWorth({ ...base, orderUnits: 100, missingUnits: 400 })).toBe(200);
    expect(expansionWorth({ ...base, orderUnits: 100, missingUnits: 40 })).toBe(80);
    expect(expansionWorth({ ...base, profitPerUnit: -2, orderUnits: 1, missingUnits: 1 })).toBe(0);
  });

  it("never plans to spend more than spare cash", () => {
    const base = { savedLocal: 100, revenuePerTurnLocal: 1000, sharePct: 10 };
    expect(expansionFunds({ ...base, spareCashLocal: 5000 })).toBe(200);
    expect(expansionFunds({ ...base, spareCashLocal: 150 })).toBe(150);
    expect(expansionFunds({ ...base, spareCashLocal: -50 })).toBe(0);
  });

  it("says how long the next plant takes to save for", () => {
    expect(turnsToAfford(950, 1000, 10)).toBe(10);
    expect(turnsToAfford(0, 1000, 10)).toBe(0);
    expect(turnsToAfford(950, 0, 10)).toBeNull();
  });
});
