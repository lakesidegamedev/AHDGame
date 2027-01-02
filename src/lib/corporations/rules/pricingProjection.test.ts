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
      posture: 0,
    });
    const high = projectPricingPosture({
      outputs: glutOutputs,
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
          posture,
        }).totalEstSold
    );
    for (let i = 1; i < solds.length; i++) {
      expect(solds[i]).toBeLessThanOrEqual(solds[i - 1] + 1e-6);
    }
  });

  it("tests a given price instead of the target when one is sent", () => {
    const [machinery] = glutOutputs;
    const held = projectPricingPosture({
      outputs: [{ ...machinery, askUnitPrice: 18_000 }],
      posture: 0,
    });
    expect(held.rows[0].newAsk).toBe(18_000);
    expect(held.totalEstSold).toBeLessThan(machinery.soldUnits);
  });
});
