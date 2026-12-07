import { describe, expect, it } from "vitest";
import { DEFENCE_CONTRACTOR_LIMIT, topDefenceContractors } from "./defenceContractors";

const order = (
  over: Partial<{
    corporationId: string;
    supplierName: string;
    lotsOrdered: number;
    pricePerLot: number;
    status: string;
  }> = {}
) => ({
  corporationId: "c1",
  supplierName: "Uralvagon Industrial",
  lotsOrdered: 4,
  pricePerLot: 1_000,
  status: "active",
  ...over,
});

function rank(over: Partial<Parameters<typeof topDefenceContractors>[0]> = {}) {
  return topDefenceContractors({
    contracts: [order()],
    defenceLine: 100_000,
    ...over,
  });
}

describe("topDefenceContractors", () => {
  it("sums a corporation's orders into one figure and counts them", () => {
    const [row] = rank({
      contracts: [order({ lotsOrdered: 4 }), order({ lotsOrdered: 6, status: "complete" })],
    });
    expect(row.value).toBe(10_000);
    expect(row.orders).toBe(2);
  });

  it("expresses each contractor as a share of the annual defence line", () => {
    const [row] = rank({ defenceLine: 20_000 });
    expect(row.shareOfDefenceLine).toBeCloseTo(0.2);
  });

  // A contract that was torn up or refused never became work, so it cannot make a
  // contractor look large.
  it("ignores cancelled and declined orders", () => {
    expect(rank({ contracts: [order({ status: "cancelled" })] })).toEqual([]);
    expect(rank({ contracts: [order({ status: "declined" })] })).toEqual([]);
  });

  it("ranks by value and keeps only the requested names", () => {
    const rows = rank({
      contracts: [
        order({ corporationId: "small", supplierName: "Small Arms Co", lotsOrdered: 1 }),
        order({ corporationId: "big", supplierName: "Big Works", lotsOrdered: 9 }),
        order({ corporationId: "mid", supplierName: "Mid Plant", lotsOrdered: 4 }),
      ],
      limit: 2,
    });
    expect(rows.map((row) => row.name)).toEqual(["Big Works", "Mid Plant"]);
    expect(rows).toHaveLength(2);
  });

  it("defaults to the panel's own limit and reports no share without a line", () => {
    const contracts = Array.from({ length: DEFENCE_CONTRACTOR_LIMIT + 2 }, (_, i) =>
      order({ corporationId: `c${i}`, supplierName: `Supplier ${i}`, lotsOrdered: i + 1 })
    );
    const rows = rank({ contracts, defenceLine: 0 });
    expect(rows).toHaveLength(DEFENCE_CONTRACTOR_LIMIT);
    expect(rows[0].shareOfDefenceLine).toBe(0);
  });
});
