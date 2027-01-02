import { describe, expect, it } from "vitest";
import { inputBuyingLimits } from "./inputBuyingRules";

const line = (unitsPerOutput: number, price: number) => ({
  unitsPerOutput,
  referenceUnitPrice: price,
  maximumUnitPrice: price * 1.25,
});

describe("inputBuyingLimits", () => {
  const recipe = [line(2, 10), line(1, 20)];

  it("keeps the market rule when the owner has not chosen", () => {
    expect(inputBuyingLimits(undefined, recipe, 100)).toEqual([12.5, 25]);
    expect(inputBuyingLimits("normal", recipe, 100)).toEqual([12.5, 25]);
  });

  it("gives an input only the room the sales share leaves", () => {
    // Half of 84 is 42, and the basket costs 40 today: 2 to spare.
    expect(inputBuyingLimits("strict", recipe, 84)).toEqual([11, 22]);
  });

  it("never bids above the market rule to protect a margin", () => {
    expect(inputBuyingLimits("careful", recipe, 1000)).toEqual([12.5, 25]);
  });

  it("bids under the market once inputs already take too much of sales", () => {
    // Half of 40 is 20, half the 40 the basket costs.
    expect(inputBuyingLimits("strict", recipe, 40)).toEqual([5, 10]);
  });

  it("outbids the market rule to stay supplied", () => {
    expect(inputBuyingLimits("extra", recipe, 10)).toEqual([25, 50]);
    expect(inputBuyingLimits("any", recipe, 10)).toEqual([50, 100]);
  });

  it("leaves a recipe it cannot value alone", () => {
    expect(inputBuyingLimits("strict", recipe, 0)).toEqual([12.5, 25]);
    expect(inputBuyingLimits("strict", [], 10)).toEqual([]);
  });
});
