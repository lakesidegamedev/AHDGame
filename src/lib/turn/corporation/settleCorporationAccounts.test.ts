import { describe, expect, it } from "vitest";
import { allocateAdvertisingSellerAnchors } from "./settleCorporationAccounts";

describe("advertising seller allocation", () => {
  it("conserves the funded buyer book with the remainder on the last seller", () => {
    const sellers = [
      ["one", 2],
      ["two", 3],
      ["three", 7],
    ] as const;
    const spend = 10.37;
    const allocations = allocateAdvertisingSellerAnchors(spend, sellers, 12);
    expect(allocations.get("one")).toBe(spend * (2 / 12));
    expect(allocations.get("two")).toBe(spend * (3 / 12));
    expect(allocations.get("three")).toBe(
      spend - ((allocations.get("one") ?? 0) + (allocations.get("two") ?? 0))
    );
    expect([...allocations.values()].reduce((sum, amount) => sum + amount, 0)).toBe(spend);
  });

  it("keeps pooled seller receipts within floating precision of buyer by seller settlement", () => {
    const buyers = Array.from({ length: 60 }, (_, index) => 1000 + index / 7);
    const sellers = [
      ["one", 50_000],
      ["two", 25_000],
    ] as const;
    const reference = new Map<string, number>();
    for (const spend of buyers) {
      let allocated = 0;
      for (let index = 0; index < sellers.length; index++) {
        const [id, delivered] = sellers[index];
        const amount =
          index === sellers.length - 1 ? spend - allocated : spend * (delivered / 75_000);
        allocated += amount;
        reference.set(id, (reference.get(id) ?? 0) + amount);
      }
    }
    const pooled = allocateAdvertisingSellerAnchors(
      buyers.reduce((sum, spend) => sum + spend, 0),
      sellers,
      75_000
    );
    for (const [id, amount] of pooled) {
      expect(Math.abs(amount - (reference.get(id) ?? 0))).toBeLessThan(1e-8);
    }
  });
});
