import { describe, expect, it } from "vitest";
import { marketFallGap } from "./marketFall";

const at = (turn: number, marketIndex: number, marketCap = marketIndex) => ({
  turn,
  marketIndex,
  marketCap,
});

describe("marketFallGap", () => {
  it("measures the fall from the recent high beyond a normal swing", () => {
    expect(marketFallGap([at(3, 60), at(1, 80), at(2, 100)], 100)).toBeCloseTo(20);
  });

  it("is negative for a market at its high", () => {
    expect(marketFallGap([at(1, 80), at(2, 100)], 100)).toBeCloseTo(-20);
  });

  it("ignores markets that are tiny next to the economy", () => {
    expect(marketFallGap([at(1, 100, 1), at(2, 20, 0.2)], 100)).toBeNull();
  });

  it("keeps counting a market that shrank below the size floor by crashing", () => {
    expect(marketFallGap([at(1, 100, 3), at(2, 20, 0.6)], 100)).toBeCloseTo(60);
  });

  it("has no reading without history or GDP", () => {
    expect(marketFallGap([at(1, 100)], 100)).toBeNull();
    expect(marketFallGap([at(1, 100), at(2, 50)], 0)).toBeNull();
  });
});
