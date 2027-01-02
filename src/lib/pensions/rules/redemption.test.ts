import { describe, expect, it } from "vitest";
import { planSchemeUnitSales, splitPensionPayment } from "./redemption";

const holding = { fundId: "a", units: 1000, navAnchor: 100, fundCashAnchor: 10_000_000 };

describe("planSchemeUnitSales", () => {
  it("sells enough to pay and refill the buffer when cash has run out", () => {
    const [sale] = planSchemeUnitSales({
      cashAnchor: 0,
      benefitsDueAnchor: 1_000,
      holdings: [holding],
    });
    expect(sale).toEqual({ fundId: "a", units: 80, navAnchor: 100, proceedsAnchor: 8_000 });
  });

  it("sells nothing while cash covers what is due", () => {
    expect(
      planSchemeUnitSales({ cashAnchor: 1_000, benefitsDueAnchor: 1_000, holdings: [holding] })
    ).toEqual([]);
  });

  it("never sells more than it holds or more than the fund can pay", () => {
    const due = { cashAnchor: 0, benefitsDueAnchor: 1_000_000 };
    expect(planSchemeUnitSales({ ...due, holdings: [holding] })[0].units).toBe(1000);
    const poor = { ...holding, fundCashAnchor: 5_000 };
    expect(planSchemeUnitSales({ ...due, holdings: [poor] })[0].units).toBe(5);
    expect(planSchemeUnitSales({ ...due, holdings: [{ ...holding, navAnchor: 0 }] })).toEqual([]);
  });
});

describe("splitPensionPayment", () => {
  it("pays by population and hands out the whole amount", () => {
    const shares = splitPensionPayment(100, [
      { walletId: "x", population: 3 },
      { walletId: "y", population: 1 },
    ]);
    expect(shares).toEqual([
      { walletId: "x", amount: 75 },
      { walletId: "y", amount: 25 },
    ]);
  });

  it("splits evenly when nobody is counted, and pays nobody without wallets", () => {
    expect(
      splitPensionPayment(10, [
        { walletId: "x", population: 0 },
        { walletId: "y", population: 0 },
      ]).map((s) => s.amount)
    ).toEqual([5, 5]);
    expect(splitPensionPayment(10, [])).toEqual([]);
  });
});
