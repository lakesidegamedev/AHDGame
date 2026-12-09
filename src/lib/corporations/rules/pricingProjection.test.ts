import { describe, expect, it } from "vitest";
import { projectPricingPosture, type PricingProjectionOutputInput } from "./pricingProjection";

describe("projectPricingPosture", () => {
  const glutOutputs: PricingProjectionOutputInput[] = [
    {
      commodity: "machinery",
      label: "Machinery",
      marketUnitPrice: 15_820,
      paidUnitPrice: 15_820,
      unitCost: 12_140,
      offeredUnits: 840,
      soldUnits: 680,
      bookDemandRatio: 0.81,
    },
    {
      commodity: "steel",
      label: "Steel",
      marketUnitPrice: 8_940,
      paidUnitPrice: 8_940,
      unitCost: 7_480,
      offeredUnits: 520,
      soldUnits: 422,
      bookDemandRatio: 0.81,
    },
  ];

  it("reconciles row totals strictly to summary totals", () => {
    const res = projectPricingPosture({
      outputs: glutOutputs,
      pricingMode: "market",
      posture: 0.2,
    });
    const sumSold = res.rows.reduce((s, r) => s + r.estSoldUnits, 0);
    const sumRev = res.rows.reduce((s, r) => s + r.estRevenue, 0);
    const sumProfit = res.rows.reduce((s, r) => s + r.estProfit, 0);
    expect(res.totalEstSold).toBeCloseTo(sumSold, 6);
    expect(res.totalEstRevenue).toBeCloseTo(sumRev, 6);
    expect(res.totalEstProfit).toBeCloseTo(sumProfit, 6);
  });

  it("drops unit sales and profit sharply when pricing +20% above a glutted market", () => {
    const base = projectPricingPosture({
      outputs: glutOutputs,
      pricingMode: "market",
      posture: 0,
    });
    const high = projectPricingPosture({
      outputs: glutOutputs,
      pricingMode: "market",
      posture: 0.2,
    });
    expect(high.totalEstSold).toBeLessThan(base.totalEstSold * 0.5);
    expect(high.totalEstProfit).toBeLessThan(base.totalEstProfit);
    expect(high.totalEstProfit).toBeLessThan(0);
  });

  it("keeps unit sales strictly monotonic as price rises from -20% to +20%", () => {
    const steps = [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2];
    const solds = steps.map(
      (posture) =>
        projectPricingPosture({
          outputs: glutOutputs,
          pricingMode: "market",
          posture,
        }).totalEstSold
    );
    for (let i = 1; i < solds.length; i++) {
      expect(solds[i]).toBeLessThanOrEqual(solds[i - 1] + 1e-6);
    }
  });

  it("projects Cost-plus fills first on high-margin sectors while warning via profit drop", () => {
    const highMargin: PricingProjectionOutputInput[] = [
      {
        commodity: "consulting_services",
        label: "Consulting Services",
        marketUnitPrice: 132_861.54,
        paidUnitPrice: 132_861.54,
        unitCost: 24_120,
        offeredUnits: 492,
        soldUnits: 492,
        bookDemandRatio: 1.04,
      },
    ];
    const cp = projectPricingPosture({
      outputs: highMargin,
      pricingMode: "costPlus",
      posture: 0.1,
    });
    expect(cp.totalFillPct).toBeCloseTo(100, 1);
    expect(cp.totalEstProfit).toBeGreaterThan(0);
    expect(cp.profitDiff).toBeLessThan(0);
    expect(cp.avgPriceRatio).toBeLessThan(0.25);
  });
});
