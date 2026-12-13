import { describe, expect, it } from "vitest";
import { PERISHABLE_AUTO_COVER_CAP, targetCoverForGood } from "./strategies";
import {
  bidCeiling,
  MIN_RESALE_MARGIN,
  ORDER_STEP_LIMIT,
  priceDamper,
  restockOrder,
} from "./replenishment";

const base = {
  expectedSales: 100,
  targetCoverTurns: 3,
  onHand: 200,
  lastOrder: 100,
  shelfSpace: 1000,
  wholesale: 1,
  reference: 1,
  opportunistic: false,
};

describe("restockOrder", () => {
  it("tops stock up to the target cover", () => {
    expect(restockOrder(base)).toBeCloseTo(100);
  });

  it("orders nothing when overstocked", () => {
    expect(restockOrder({ ...base, onHand: 400 })).toBe(0);
  });

  it("grows an order by a bounded step", () => {
    expect(restockOrder({ ...base, onHand: 0 })).toBeCloseTo(100 * (1 + ORDER_STEP_LIMIT));
  });

  it("buys less into a price spike and more when wholesale is cheap", () => {
    expect(restockOrder({ ...base, wholesale: 1.6 })).toBeLessThan(100);
    expect(restockOrder({ ...base, wholesale: 0.8 })).toBeGreaterThan(100);
  });

  it("fills to shelf space when buying opportunistically into cheap wholesale", () => {
    expect(restockOrder({ ...base, wholesale: 0.8, opportunistic: true })).toBeCloseTo(800);
  });

  it("never orders past shelf space", () => {
    expect(restockOrder({ ...base, onHand: 0, shelfSpace: 50 })).toBe(50);
  });
});

describe("price limits", () => {
  it("clamps the damper", () => {
    expect(priceDamper(1, 10)).toBe(0.5);
    expect(priceDamper(10, 1)).toBe(1.5);
  });

  it("bids at most the direct price less a minimum margin", () => {
    expect(bidCeiling(1, 0.4)).toBeCloseTo(1 / (0.6 * (1 + MIN_RESALE_MARGIN)));
  });

  it("caps auto food cover inside deep e-commerce hubs while keeping full cover on non-perishables", () => {
    expect(targetCoverForGood({ strategyId: "ecommerce_fulfillment" }, "food")).toBe(
      PERISHABLE_AUTO_COVER_CAP
    );
    expect(targetCoverForGood({ strategyId: "ecommerce_fulfillment" }, "electronics")).toBe(10);
    expect(
      targetCoverForGood({ strategyId: "ecommerce_fulfillment", targetCoverTurns: 8 }, "food")
    ).toBe(8);
    expect(
      targetCoverForGood(
        { strategyId: "ecommerce_fulfillment", targetCoverByGood: { food: 2 } },
        "food"
      )
    ).toBe(2);
  });
});
