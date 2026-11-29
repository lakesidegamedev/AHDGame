import { describe, it, expect } from "vitest";
import { conservedAllocation } from "./conservedAllocation";
import { computeInKindEquityDistribution } from "../inKindEquityDistribution";

describe("conserved liquidation pools", () => {
  it("distributes a one-unit estate across 200 creditors without minting", () => {
    const amounts = conservedAllocation(
      1,
      Array.from({ length: 200 }, () => 1)
    );
    expect(amounts.reduce((sum, n) => sum + n, 0)).toBe(1);
    expect(amounts.filter((n) => n > 0)).toHaveLength(100);
  });
  it.each([0, 0.001, 1.005, 100.5, 999999999.99])(
    "preserves the complete %s estate including sub-cent residue",
    (pool) => {
      const amounts = conservedAllocation(pool, [1, 3, 7, 0, 19]);
      expect(amounts.reduce((sum, n) => sum + n, 0)).toBe(pool);
      expect(amounts.every((n) => n >= 0)).toBe(true);
      expect(amounts[3]).toBe(0);
    }
  );
  it("handles drift in either direction without multiplying equity", () => {
    for (const totalShares of [1, 100, 120, 100000000]) {
      const result = computeInKindEquityDistribution({
        shareholders: [
          { id: "a", kind: "character", shares: 60 },
          { id: "b", kind: "fund", shares: 60 },
        ],
        totalShares,
        publicFloatShares: 0,
        blockShares: 100,
      });
      expect(
        result.allocations.reduce((sum, row) => sum + row.shares, 0) + result.publicFloatShares
      ).toBe(100);
    }
  });
  it("refuses invalid or unrepresentable allocation inputs", () => {
    expect(() => conservedAllocation(1, [])).toThrow();
    expect(() => conservedAllocation(Infinity, [1])).toThrow();
    expect(() => conservedAllocation(1, [-1])).toThrow();
    expect(() => conservedAllocation(Number.MAX_VALUE, [1])).toThrow();
  });
});
