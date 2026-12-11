import { describe, expect, it } from "vitest";
import { stepLogisticsMarket, summarizeRetailFreight } from "./logistics";
import { storeFreightUnits, strategyRules } from "./strategies";

describe("store freight intensity", () => {
  it("pulls far more freight per unit for e-commerce than brick & mortar, especially cross-state", () => {
    const bm = storeFreightUnits({
      rules: strategyRules("brick_mortar"),
      unitsSold: 100,
      unitsSoldOutsideHome: 0,
    });
    const ecomHome = storeFreightUnits({
      rules: strategyRules("ecommerce"),
      unitsSold: 100,
      unitsSoldOutsideHome: 0,
    });
    const ecomCross = storeFreightUnits({
      rules: strategyRules("ecommerce"),
      unitsSold: 100,
      unitsSoldOutsideHome: 100,
    });
    expect(ecomHome.totalUnits).toBeGreaterThanOrEqual(bm.totalUnits * 10);
    expect(ecomCross.totalUnits).toBeGreaterThanOrEqual(bm.totalUnits * 15);
    expect(ecomCross.interstateUnits).toBeGreaterThan(0);
    expect(bm.interstateUnits).toBe(0);
  });

  it("summarizes local and e-commerce freight demand cleanly", () => {
    const summary = summarizeRetailFreight([
      {
        storeId: "bm",
        homeStateId: "a",
        strategyId: "brick_mortar",
        localUnits: 5,
        interstateUnits: 0,
        totalUnits: 5,
      },
      {
        storeId: "ec",
        homeStateId: "a",
        strategyId: "ecommerce",
        localUnits: 20,
        interstateUnits: 14,
        totalUnits: 34,
      },
    ]);
    expect(summary.totalUnits).toBe(39);
    expect(summary.localFormatsUnits).toBe(5);
    expect(summary.ecommerceFormatsUnits).toBe(34);
    expect(summary.byState.a).toBe(39);
  });
});

describe("stepLogisticsMarket", () => {
  const config = {
    nonRetailDemandUnits: 100,
    basePrice: 1,
    priceExponent: 2,
    priceSmoothing: 0.25,
    maxCapacityGrowthPerTurn: 0.03,
    expansionPriceThreshold: 1.05,
  };

  it("stays calm and fully available when supply covers demand", () => {
    const res = stepLogisticsMarket({
      state: { capacityUnits: 160, price: 1 },
      retailFreightUnits: 50,
      config,
    });
    expect(res.availability).toBe(1);
    expect(res.price).toBeLessThanOrEqual(1);
    expect(res.nextState.capacityUnits).toBeCloseTo(160);
  });

  it("rations freight, raises prices, and grows capacity when an e-commerce surge overloads logistics", () => {
    let state = { capacityUnits: 160, price: 1 };
    let firstTight = 1;
    let peakPrice = 1;
    for (let t = 0; t < 30; t++) {
      const res = stepLogisticsMarket({ state, retailFreightUnits: 140, config });
      if (t === 0) firstTight = res.availability;
      peakPrice = Math.max(peakPrice, res.price);
      state = res.nextState;
    }
    expect(firstTight).toBeLessThan(0.7);
    expect(peakPrice).toBeGreaterThan(1.4);
    expect(state.capacityUnits).toBeGreaterThan(210);
  });
});
