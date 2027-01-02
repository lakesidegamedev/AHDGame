import { describe, expect, it } from "vitest";
import { paidTradeByCountry, paidTradePressure } from "./paidTradePressure";

describe("paid trade", () => {
  it("counts every cross-border sale once for each side, so the world nets to zero", () => {
    const trade = paidTradeByCountry([
      { sellerCountry: "CN", buyerCountry: "US", amount: 70 },
      { sellerCountry: "US", buyerCountry: "CN", amount: 20 },
      { sellerCountry: "US", buyerCountry: "US", amount: 999 },
    ]);
    expect(trade).toEqual({ CN: { sold: 70, bought: 20 }, US: { sold: 20, bought: 70 } });
  });

  it("settles on the balance as a share of GDP and never passes the bound", () => {
    let prior: number | null = null;
    for (let i = 0; i < 200; i++)
      prior = paidTradePressure({ trade: { sold: 50, bought: 100 }, gdpAnchor: 48_000, prior });
    expect(prior).toBeCloseTo(-0.2, 2);
    for (let i = 0; i < 200; i++)
      prior = paidTradePressure({ trade: { sold: 1e9, bought: 0 }, gdpAnchor: 48_000, prior });
    expect(prior).toBeLessThanOrEqual(0.5);
    expect(prior).toBeGreaterThan(0.49);
  });

  it("keeps the last reading when GDP is unusable", () => {
    const trade = { sold: 1, bought: 2 };
    expect(paidTradePressure({ trade, gdpAnchor: 0, prior: -0.1 })).toBe(-0.1);
    expect(paidTradePressure({ trade, gdpAnchor: Number.NaN, prior: undefined })).toBeNull();
  });
});
