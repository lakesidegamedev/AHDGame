import { describe, expect, it } from "vitest";
import {
  averageMarkup,
  bestResponseMarkup,
  costBasis,
  FEATURED_SHARE_REF,
  headlineMarkup,
  headlineProminence,
  isLossLeader,
  LOSS_LEADER_FLOOR,
  markupFor,
  NPP_MARKUP_STEP,
  nppMarkup,
  optimalRetailMarkup,
  recommendedRetailPricing,
  shelfPrice,
} from "./pricing";
import type { StorePricing } from "./types";

const pricing: StorePricing = { basis: "average_cost", blanketMarkup: 0.2 };

describe("markups", () => {
  it("uses a per-good override, floored at the deepest allowed loss", () => {
    const p = { ...pricing, overrides: { electronics: 0.35, food: -0.9 } };
    expect(markupFor(p, "electronics")).toBe(0.35);
    expect(markupFor(p, "food")).toBe(LOSS_LEADER_FLOOR);
    expect(markupFor(p, "consumer_goods")).toBe(0.2);
  });

  it("blends featured loss-leader items into the average and scales headline visibility smoothly", () => {
    const full = {
      ...pricing,
      lossLeader: { good: "food" as const, markup: -0.3, featuredShare: FEATURED_SHARE_REF },
    };
    expect(averageMarkup(full, "food")).toBeCloseTo(0.9 * 0.2 + 0.1 * -0.3);
    expect(headlineMarkup(full, "food")).toBeCloseTo(-0.3);
    expect(isLossLeader(full, "food")).toBe(true);
    expect(averageMarkup(full, "electronics")).toBe(0.2);

    // Tiny bait promos barely shift the headline shoppers notice.
    const bait = {
      ...pricing,
      lossLeader: { good: "food" as const, markup: -0.5, featuredShare: 0.005 },
    };
    expect(headlineProminence(0.005)).toBeLessThan(0.02);
    expect(headlineMarkup(bait, "food")).toBeGreaterThan(0.18);
    expect(headlineProminence(0.08)).toBeGreaterThan(0.85);
    expect(headlineProminence(0.25)).toBe(1);
  });
});

describe("costBasis", () => {
  const line = { units: 10, averageCost: 0.9 };
  it("prices off stock at average cost and off wholesale at replacement cost", () => {
    expect(costBasis(line, 1.5, "average_cost")).toBe(0.9);
    expect(costBasis(line, 1.5, "replacement_cost")).toBe(1.5);
    expect(costBasis({ units: 0, averageCost: 0.9 }, 1.5, "average_cost")).toBe(1.5);
  });
});

describe("shelfPrice", () => {
  const base = {
    wholesale: 1,
    pricing,
    good: "food" as const,
    targetCoverTurns: 2,
  };

  it("is cost plus markup within the cover", () => {
    const { price } = shelfPrice({
      ...base,
      line: { units: 200, averageCost: 1 },
      expectedSales: 100,
    });
    expect(price).toBeCloseTo(1.2);
  });

  it("marks down stock well past the cover target", () => {
    const { price } = shelfPrice({
      ...base,
      line: { units: 1200, averageCost: 1 },
      expectedSales: 100,
    });
    expect(price).toBeLessThan(1.2);
  });
});

describe("NPP pricing", () => {
  it("prices lower the more competition a store faces", () => {
    expect(bestResponseMarkup(0.2, 8)).toBeLessThan(bestResponseMarkup(0.6, 8));
  });

  it("covers its running cost, never passes the direct-buying ceiling, and moves in small steps", () => {
    const covered = nppMarkup({
      previous: 0.2,
      share: 0.3,
      elasticity: 8,
      friction: 0.3,
      variableCostRatio: 0.2,
    });
    expect(covered - 0.2).toBeCloseTo(NPP_MARKUP_STEP);
    let m = 0.2;
    for (let i = 0; i < 100; i++)
      m = nppMarkup({
        previous: m,
        share: 0.95,
        elasticity: 8,
        friction: 0.3,
        variableCostRatio: 0,
      });
    expect(m).toBeCloseTo(0.3 / 0.7);
  });

  it("computes higher optimal markup for a lower-elasticity specialist than a generalist", () => {
    const spec = optimalRetailMarkup({
      share: 0.3,
      elasticity: 8 * 0.72,
      friction: 0.3,
      variableCostRatio: 0.04,
    });
    const gen = optimalRetailMarkup({
      share: 0.3,
      elasticity: 8,
      friction: 0.3,
      variableCostRatio: 0.04,
    });
    expect(spec).toBeGreaterThan(gen + 0.05);
    expect(spec).toBeLessThanOrEqual(0.3 / 0.7);
  });

  it("recommends auto markups and enables a featured loss leader in volume_leader mode", () => {
    const friction = { food: 0.3, consumer_goods: 0.3, electronics: 0.25 };
    const auto = recommendedRetailPricing({
      mode: "auto",
      range: ["food", "consumer_goods", "electronics"],
      reach: "state",
      shareByGood: { food: 0.3, consumer_goods: 0.3, electronics: 0.3 },
      elasticity: 8,
      friction,
      variableCostRatioByGood: { food: 0.08, consumer_goods: 0.05, electronics: 0.05 },
    });
    expect(auto.basis).toBe("average_cost");
    expect(auto.lossLeader).toBeUndefined();
    expect(auto.overrides?.food).toBeGreaterThan(auto.overrides?.consumer_goods ?? 0);

    const vol = recommendedRetailPricing({
      mode: "volume_leader",
      range: ["food", "consumer_goods", "electronics"],
      reach: "country",
      shareByGood: { food: 0.3, consumer_goods: 0.3, electronics: 0.3 },
      elasticity: 8,
      friction,
      variableCostRatioByGood: { food: 0.08, consumer_goods: 0.05, electronics: 0.05 },
    });
    expect(vol.basis).toBe("replacement_cost");
    expect(vol.lossLeader?.good).toBe("food");
    expect(vol.lossLeader?.markup).toBe(-0.22);
    expect(vol.overrides?.consumer_goods).toBeGreaterThan(auto.overrides?.consumer_goods ?? 0);
  });
});
