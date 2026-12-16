import { describe, expect, it } from "vitest";
import { currentMoneyGrowth } from "./growthSignal";
import { MONEY_ACCOUNTING_VERSION } from "./calculate";

describe("comparable money-growth signal", () => {
  it.each([undefined, 1, 2, 3, 4])(
    "rejects a different accounting version %s",
    (accountingVersion) => {
      expect(currentMoneyGrowth({ accountingVersion, annualizedM2GrowthPct: 100 })).toBeNull();
    }
  );
  it("preserves warmup and missing observations while accepting actual zero growth", () => {
    expect(currentMoneyGrowth(null)).toBeNull();
    expect(
      currentMoneyGrowth({
        accountingVersion: MONEY_ACCOUNTING_VERSION,
        annualizedM2GrowthPct: null,
      })
    ).toBeNull();
    expect(
      currentMoneyGrowth({ accountingVersion: MONEY_ACCOUNTING_VERSION, annualizedM2GrowthPct: 0 })
    ).toBe(0);
  });
});
