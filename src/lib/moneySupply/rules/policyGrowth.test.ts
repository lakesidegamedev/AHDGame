import { describe, expect, it } from "vitest";
import { policyMoneyGrowth, policyMoneyStock, policyStockHistory } from "./policyGrowth";

describe("money growth used for policy", () => {
  it("keeps dues and cross-currency aid neutral until recipients spend the funds", () => {
    const source = policyStockHistory([
      { turn: 1, m2: 160, governmentLiquid: 60, organizationLiquid: 0, accountingVersion: 3 },
      { turn: 25, m2: 160, governmentLiquid: 20, organizationLiquid: 40, accountingVersion: 4 },
    ]);
    expect(policyMoneyGrowth(source, 25)).toBe(0);
    expect(policyMoneyStock({ m2: 120, governmentLiquid: 20, organizationLiquid: 0 })).toBe(
      source.get(25)
    );
    expect(policyMoneyStock({ m2: 280, governmentLiquid: 80 })).toBe(200);
    expect(policyMoneyStock({ m2: 280, governmentLiquid: 70 })).toBe(210);
  });

  it("skips old snapshots with missing public balances", () => {
    const stocks = policyStockHistory([
      { turn: 1, m2: 160, governmentLiquid: 60, accountingVersion: 4 },
      { turn: 2, m2: 160, organizationLiquid: 40, accountingVersion: 3 },
    ]);
    expect(stocks.size).toBe(0);
  });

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
