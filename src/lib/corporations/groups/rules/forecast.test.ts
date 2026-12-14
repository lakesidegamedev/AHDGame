import { describe, it, expect } from "vitest";
import { coordinationFixture } from "./testFixtures";
import { estimateGroupSupply, type GroupForecastBasis } from "./forecast";
describe("participation-sensitive market estimates", () => {
  it("recomputes group and corporation differences on opt-out", () => {
    const f = coordinationFixture();
    const basis: GroupForecastBasis = {
      turn: 10,
      rootId: "r",
      memberIds: ["s", "b"],
      cashByMember: { s: 1000, b: 1000 },
      complete: true,
      books: [{ ...f, sellers: f.sellers.map((s) => ({ ...s, openFill: 0.5, quoteFactor: 1.2 })) }],
    };
    const on = estimateGroupSupply(basis, f.members, 11)!;
    expect(on.total.revenueDifference).toBeCloseTo(80);
    expect(on.total.internalTradingValue).toBe(200);
    f.members[1].preference!.enabled = false;
    const off = estimateGroupSupply(basis, f.members, 11)!;
    expect(off.total.revenueDifference).toBe(0);
    expect(off.total.internalTradingValue).toBe(0);
  });
  it("includes the buyer benchmark price difference and preserves corporate sums", () => {
    const f = coordinationFixture();
    f.buyers[0].publicPriceFactor = 0.8;
    const basis: GroupForecastBasis = {
      turn: 10,
      rootId: "r",
      memberIds: ["s", "b"],
      cashByMember: {},
      complete: true,
      books: [
        {
          ...f,
          benchmarkFactor: 1,
          sellers: f.sellers.map((s) => ({ ...s, openFill: 1, quoteFactor: 1 })),
        },
      ],
    };
    const result = estimateGroupSupply(basis, f.members, 11)!;
    expect(result.total.revenueDifference).toBe(0);
    expect(result.total.operatingProfitDifference).toBeCloseTo(-40);
    expect(result.corporations.reduce((n, c) => n + c.operatingProfitDifference, 0)).toBe(
      result.total.operatingProfitDifference
    );
    basis.complete = false;
    expect(estimateGroupSupply(basis, f.members, 11)).toBeNull();
    basis.complete = true;
    expect(estimateGroupSupply(basis, f.members.slice(0, 1), 11)).toBeNull();
  });
});

it("recalculates saved discounts without inventing group profit or changing gross sales", () => {
  const f = coordinationFixture();
  const basis: GroupForecastBasis = {
    turn: 10,
    rootId: "r",
    memberIds: ["s", "b"],
    cashByMember: {},
    complete: true,
    books: [{ ...f, sellers: f.sellers.map((s) => ({ ...s, openFill: 1, quoteFactor: 1 })) }],
  };
  const before = estimateGroupSupply(basis, f.members, 11)!;
  f.members.forEach((m) => {
    m.supplyDiscount = 0.35;
  });
  const after = estimateGroupSupply(basis, f.members, 11)!;
  expect(after.total.operatingProfitDifference).toBeCloseTo(before.total.operatingProfitDifference);
  expect(after.total.coordinatedRevenue).toBe(before.total.coordinatedRevenue);
  expect(after.corporations.find((c) => c.id === "s")!.operatingProfitDifference).toBe(-70);
  expect(after.corporations.find((c) => c.id === "b")!.operatingProfitDifference).toBe(70);
  expect(after.total.internalTradingValue).toBe(130);
  f.members[1].preference!.enabled = false;
  expect(estimateGroupSupply(basis, f.members, 11)!.total.internalTradingValue).toBe(0);
});

it("avoids double-allocating sellers or double-counting baseline revenue across serialized cross-region slices", () => {
  const f = coordinationFixture();
  const seller = {
    ...f.sellers[0],
    sectorId: "ss_ab",
    countryId: "CA",
    stateId: "CA_AB",
    units: 100,
    physicalUnits: 100,
    committedUnits: 0,
    openFill: 0.5,
    quoteFactor: 1,
  };
  const buyerVie = {
    ...f.buyers[0],
    sectorId: "bb_vie",
    countryId: "AT",
    stateId: "AT_VIE",
    requiredUnits: 70,
  };
  const buyerMad = {
    ...f.buyers[0],
    sectorId: "bb_mad",
    countryId: "ES",
    stateId: "ES_MAD",
    requiredUnits: 70,
  };
  const basis: GroupForecastBasis = {
    turn: 10,
    rootId: "r",
    memberIds: ["s", "b"],
    cashByMember: { s: 1000, b: 1000 },
    complete: true,
    books: [
      {
        ...f,
        supply: 100,
        demand: 100,
        sellers: [seller],
        buyers: [buyerVie],
        laneQuotes: [
          {
            supplierSectorId: "ss_ab",
            buyerSectorId: "bb_vie",
            hops: 6,
            freightPerUnitAnchor: 0.5,
          },
        ],
      },
      {
        ...f,
        supply: 100,
        demand: 100,
        sellers: [seller],
        buyers: [buyerMad],
        laneQuotes: [
          {
            supplierSectorId: "ss_ab",
            buyerSectorId: "bb_mad",
            hops: 6,
            freightPerUnitAnchor: 0.5,
          },
        ],
      },
    ],
  };
  const forecast = estimateGroupSupply(basis, f.members, 11)!;
  const sellerRow = forecast.corporations.find((c) => c.id === "s")!;
  // Seller has 100 units at price 2, openFill 0.5 => independent revenue 100 (counted once, not 200).
  expect(sellerRow.independentRevenue).toBeCloseTo(100);
  // Across both slices, 70 + 30 = 100 units reserved => coordinated revenue 200.
  expect(sellerRow.coordinatedRevenue).toBeCloseTo(200);
  expect(forecast.total.internalTradingValue).toBeCloseTo(200);
});
