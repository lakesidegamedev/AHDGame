import { describe, expect, it } from "vitest";
import { policyMoneyGrowth, policyMoneyStock } from "./policyGrowth";

describe("money growth used for policy", () => {
  it("counts money when the treasury pays households and eases the shock in and out", () => {
    const stocks = new Map<number, number>();
    for (let turn = 0; turn <= 57; turn++) {
      const paid = turn >= 30;
      stocks.set(turn, policyMoneyStock({ m2: 200, governmentLiquid: paid ? 90 : 100 }));
    }
    // A 10% rise over half a year annualizes to 21%. Each of four readings carries a quarter.
    expect(policyMoneyGrowth(stocks, 29)).toBe(0);
    expect(policyMoneyGrowth(stocks, 30)).toBeCloseTo(5.25);
    expect(policyMoneyGrowth(stocks, 33)).toBeCloseTo(21);
    expect(policyMoneyGrowth(stocks, 54)).toBeCloseTo(15.75);
    expect(policyMoneyGrowth(stocks, 57)).toBe(0);
  });

  it("does not substitute stale growth when the closing stock or comparison is unavailable", () => {
    const stocks = new Map([
      [0, 100],
      [24, 110],
    ]);
    expect(policyMoneyGrowth(stocks, 25)).toBeNull();
    expect(
      policyMoneyGrowth(
        new Map([
          [0, 100],
          [11, 150],
        ]),
        11
      )
    ).toBeNull();
  });
});
