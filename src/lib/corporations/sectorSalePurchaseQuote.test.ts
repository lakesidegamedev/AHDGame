import { describe, expect, it } from "vitest";
import {
  securedSaleBuyerCostLocal,
  securedSaleFeeLocal,
  settlesThroughSecuredSale,
} from "./sectorSalePurchaseQuote";

describe("secured sale purchase quote", () => {
  it("follows the claim state, not the listing's pledged flag", () => {
    expect(settlesThroughSecuredSale({ loanFunded: true, status: "building" })).toBe(true);
    expect(settlesThroughSecuredSale({ loanFunded: true, status: "released" })).toBe(true);
    expect(settlesThroughSecuredSale({ loanFunded: false, status: "building" })).toBe(false);
    expect(settlesThroughSecuredSale({ loanFunded: true, status: "cancelled" })).toBe(false);
    expect(settlesThroughSecuredSale(undefined)).toBe(false);
  });

  it("keeps the base price unrounded so it equals the settled debit", () => {
    const input = {
      priceAnchor: 1_402_339,
      buyerCurrency: "CAD" as const,
      securedCurrency: "CAD" as const,
      buyerRate: 1.1547604898680277,
    };
    expect(securedSaleFeeLocal(input)).toBe(0);
    expect(securedSaleBuyerCostLocal(input)).toBe(1_402_339 * 1.1547604898680277);
    expect(securedSaleBuyerCostLocal(input)).not.toBe(Math.round(1_402_339 * 1.1547604898680277));
  });

  it("adds the rounded spread on a cross-currency secured sale", () => {
    const input = {
      priceAnchor: 150_000,
      buyerCurrency: "EUR" as const,
      securedCurrency: "USD" as const,
      buyerRate: 2,
    };
    expect(securedSaleFeeLocal(input)).toBe(1500);
    expect(securedSaleBuyerCostLocal(input)).toBe(301_500);
  });
});
