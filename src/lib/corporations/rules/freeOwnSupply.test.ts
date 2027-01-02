import { describe, expect, it } from "vitest";
import { freeOwnSupply } from "./freeOwnSupply";
import { inputShareOfSales } from "./inputShare";
import { sitePricingUpdate } from "./sitePricing";

type Site = Parameters<typeof freeOwnSupply>[0];
const site = (producerSettlement: Record<string, unknown>) =>
  ({ producerSettlement }) as unknown as Site;

describe("goods moved between a company's own sites for free", () => {
  it("counts what the site gave and what it took", () => {
    expect(freeOwnSupply(site({ valuationCredit: 500, valuationCharge: 120 }))).toEqual({
      given: 500,
      taken: 120,
    });
  });

  it("says nothing when nothing moved", () => {
    expect(freeOwnSupply(site({}))).toBeNull();
    expect(freeOwnSupply({})).toBeNull();
  });
});

describe("share of sales spent on inputs", () => {
  it("counts goods handed to own sites as sales", () => {
    const receipt = {
      turn: 9,
      revenue: 100,
      inputsConsumed: 60,
      products: [
        { commodity: "coal", producedUnits: 10, internalDeliveredUnits: 5, askingUnitPrice: 20 },
      ],
    };
    expect(inputShareOfSales(receipt)).toBeCloseTo(0.3);
    expect(inputShareOfSales({ turn: 9, revenue: 0, inputsConsumed: 60 })).toBeNull();
  });
});

describe("storing a site's price controls", () => {
  it("clears a control given no value and leaves absent ones alone", () => {
    const now = new Date(0);
    expect(sitePricingUpdate({ pricingPosture: 0.1, goodPricing: undefined }, now)).toEqual({
      $set: { updatedAt: now, pricingPosture: 0.1 },
      $unset: { goodPricing: "" },
    });
    expect(sitePricingUpdate({}, now)).toEqual({ $set: { updatedAt: now } });
  });
});
