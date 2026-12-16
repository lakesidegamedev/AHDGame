import { describe, expect, it } from "vitest";
import { fairForeignBuyerBudget, fairForeignBudgets } from "./sourcingPrices";

describe("foreign dispatch limits", () => {
  it("matches all buyer caps through successive rounds without changing subtraction order", () => {
    const tiny = Number.EPSILON;
    const cases = [
      [0.1, 200, 0.3, 10, 0.45, 50, 0.15],
      [3, 3, 3, 3],
      [1, 100, 8, 2, 20, 10],
      [tiny / 8, tiny / 2, tiny, tiny * 2],
      [10],
    ];
    const scratch = new Float64Array(20);
    for (const units of cases) {
      const demands = units.map((demandUnits, index) => ({
        buyerStateId: String(index),
        demandUnits,
      }));
      for (const supply of [0, tiny, tiny * 2, 1, 1.75, 12, 31.7, 1000]) {
        const caps = fairForeignBudgets(supply, demands);
        for (let buyer = 0; buyer < units.length; buyer++) {
          scratch.set(units);
          expect(fairForeignBuyerBudget(supply, scratch, units.length, buyer)).toBe(
            caps.get(String(buyer)) ?? 0
          );
        }
      }
    }
  });

  it("gives no dispatch to a buyer outside the eligible states", () => {
    expect(fairForeignBuyerBudget(20, Float64Array.of(10, 10), 2, -1)).toBe(0);
  });
});
