import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { isParentDirectedPricingProtected } from "./parentDirectedPricing";

const stamp = (untilTurn: number) => ({
  parentDirectedPricing: {
    byCorporationId: new ObjectId(),
    byUserId: new ObjectId(),
    pricingMode: "market" as const,
    pricingPosture: 0,
    atTurn: untilTurn - 48,
    untilTurn,
  },
});

describe("isParentDirectedPricingProtected", () => {
  it("protects strictly before untilTurn", () => {
    expect(isParentDirectedPricingProtected(stamp(150), 149)).toBe(true);
    expect(isParentDirectedPricingProtected(stamp(150), 150)).toBe(false);
  });

  it("is false with no stamp", () => {
    expect(isParentDirectedPricingProtected({}, 10)).toBe(false);
    expect(isParentDirectedPricingProtected({ parentDirectedPricing: null }, 10)).toBe(false);
  });
});
