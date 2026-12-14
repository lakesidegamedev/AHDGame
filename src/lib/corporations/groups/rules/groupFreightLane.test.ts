import { describe, it, expect } from "vitest";
import {
  coordinateGroupBook,
  coordinateGroupMarket,
  coordinationSlices,
  groupSupplyLaneQuote,
} from "./marketCoordination";
import { groupInputCost } from "./inputPricing";
import { coordinationFixture } from "./testFixtures";

const freight = (hops: number | null, perUnitPerHopAnchor: number, tradeOpen?: boolean) => ({
  perUnitPerHopAnchor,
  laneHops: () => hops,
  ...(tradeOpen === undefined ? {} : { tradeOpen: () => tradeOpen }),
});

describe("cross-region group supply lanes", () => {
  it("keeps a co-located delivery off the public network", () => {
    const f = coordinationFixture();
    f.freight = freight(3, 0.5);
    const result = coordinateGroupBook(f);
    expect(result.receipts).toHaveLength(1);
    expect(result.receipts[0].freightAnchor).toBeUndefined();
    expect(result.spendByBuyer.get("b")).toBeCloseTo(200);
  });

  it("charges the public rate per state-line crossing on a cross-state lane", () => {
    const f = coordinationFixture();
    f.buyers[0].stateId = "NY";
    f.freight = freight(4, 0.25);
    const result = coordinateGroupBook(f);
    expect(result.receipts).toHaveLength(1);
    const [receipt] = result.receipts;
    expect(receipt.units).toBeCloseTo(100);
    expect(receipt.amountAnchor).toBeCloseTo(200);
    // 100 units x (0.25 per unit per hop x 4 hops) = 100 anchor freight.
    expect(receipt.freightPerUnitAnchor).toBeCloseTo(1);
    expect(receipt.freightAnchor).toBeCloseTo(100);
    expect(receipt.freightHops).toBe(4);
    expect(result.spendByBuyer.get("b")).toBeCloseTo(300);
  });

  it("fails closed on a foreign lane unless trade is open", () => {
    const f = coordinationFixture();
    f.buyers[0].countryId = "DE";
    f.buyers[0].stateId = "BE";
    f.freight = freight(6, 0.25);
    expect(coordinateGroupBook(f).receipts).toEqual([]);
    f.freight = freight(6, 0.25, false);
    expect(coordinateGroupBook(f).receipts).toEqual([]);
    f.freight = freight(6, 0.25, true);
    const open = coordinateGroupBook(f);
    expect(open.receipts).toHaveLength(1);
    expect(open.receipts[0].freightAnchor).toBeCloseTo(150);
  });

  it("needs a route and a positive rate before it hauls anything", () => {
    const f = coordinationFixture();
    f.buyers[0].stateId = "NY";
    for (const priced of [
      freight(null, 0.25),
      freight(3, 0),
      freight(3, Number.NaN),
      freight(0, 0.25),
    ]) {
      f.freight = priced;
      expect(coordinateGroupBook(f).receipts).toEqual([]);
    }
    f.freight = undefined;
    expect(coordinateGroupBook(f).receipts).toEqual([]);
  });

  it("quotes a co-located lane free and refuses a lane with no states", () => {
    const f = coordinationFixture();
    expect(groupSupplyLaneQuote(f.sellers[0], f.buyers[0], freight(3, 1))).toEqual({
      hops: 0,
      freightPerUnitAnchor: 0,
    });
    expect(
      groupSupplyLaneQuote(f.sellers[0], { ...f.buyers[0], stateId: "" }, freight(3, 1))
    ).toBeNull();
    expect(groupSupplyLaneQuote(f.sellers[0], { ...f.buyers[0], stateId: "NY" })).toBeNull();
  });
});

describe("freight on the sector input-cost rail", () => {
  it("adds the full haul when the sector consumes the whole allocation", () => {
    const { cost } = groupInputCost(40, 10, 12, { units: 40, marketFactor: 1, freightAnchor: 60 });
    expect(cost).toBeCloseTo(40 * 10 + 60);
  });

  it("charges only the consumed share when the allocation is larger than the need", () => {
    const { cost, groupUnits } = groupInputCost(20, 10, 12, {
      units: 40,
      marketFactor: 1,
      freightAnchor: 60,
    });
    expect(groupUnits).toBe(20);
    expect(cost).toBeCloseTo(20 * 10 + 30);
  });

  it("leaves the public-price path untouched without freight", () => {
    expect(groupInputCost(10, 10, 12, undefined).cost).toBeCloseTo(120);
    expect(groupInputCost(10, 10, 12, { units: 4, marketFactor: 1 }).cost).toBeCloseTo(
      6 * 12 + 4 * 10
    );
  });
});

describe("cross-region slicing and market coordination", () => {
  it("pairs cross-state and open-border sellers across state slices while preserving local fallback without freight", () => {
    const f = coordinationFixture();
    f.supply = 200;
    f.sellers = [{ ...f.sellers[0], sectorId: "ss_ab", countryId: "CA", stateId: "CA_AB" }];
    f.buyers = [
      { ...f.buyers[0], sectorId: "bb_vie", countryId: "AT", stateId: "AT_VIE", requiredUnits: 40 },
      { ...f.buyers[0], sectorId: "bb_mad", countryId: "ES", stateId: "ES_MAD", requiredUnits: 40 },
    ];
    const local = new Map([
      ["AT_VIE", new Map([["steel", 1]])],
      ["ES_MAD", new Map([["steel", 1]])],
    ]);
    const demand = new Map([
      ["AT_VIE", new Map([["steel", { demand: 100 }]])],
      ["ES_MAD", new Map([["steel", { demand: 100 }]])],
    ]);

    // Without freight config, cross-border buyers receive nothing.
    expect(coordinationSlices(f, local, demand).every((s) => s.sellers.length === 0)).toBe(true);
    expect(coordinateGroupMarket(f, local, demand).receipts).toEqual([]);

    // With freight and open trade, the Alberta seller supplies both Vienna and Madrid.
    f.freight = freight(6, 0.25, true);
    const result = coordinateGroupMarket(f, local, demand);
    expect(result.receipts).toHaveLength(2);
    expect(result.receipts.map((r) => [r.buyerSectorId, r.units, r.freightHops])).toEqual([
      ["bb_vie", 40, 6],
      ["bb_mad", 40, 6],
    ]);
    expect(result.reservedBySeller.get("ss_ab")).toBeCloseTo(80);
    // 80 units * (2 goods + 1.5 freight) = 280.
    expect(result.spendByBuyer.get("b")).toBeCloseTo(280);
  });

  it("prevents double-allocation across state slices and respects committedUnits and cash caps", () => {
    const f = coordinationFixture();
    // Public supply in the world is 200, but group seller ss_ab only has 100 physical units
    // with 20 committed to existing agreements (80 remaining).
    f.supply = 200;
    f.sellers = [
      {
        ...f.sellers[0],
        sectorId: "ss_ab",
        countryId: "CA",
        stateId: "CA_AB",
        units: 100,
        physicalUnits: 100,
        committedUnits: 20,
      },
    ];
    f.buyers = [
      { ...f.buyers[0], sectorId: "bb_vie", countryId: "AT", stateId: "AT_VIE", requiredUnits: 60 },
      { ...f.buyers[0], sectorId: "bb_mad", countryId: "ES", stateId: "ES_MAD", requiredUnits: 60 },
    ];
    f.freight = freight(6, 0.25, true);
    const local = new Map([
      ["AT_VIE", new Map([["steel", 1]])],
      ["ES_MAD", new Map([["steel", 1]])],
    ]);
    // Make AT_VIE local demand (15) smaller than ss_ab's committedUnits (20) to verify
    // remote committedUnits do not falsely zero out AT_VIE's slice, while still capping ss_ab at 80.
    const demand = new Map([
      ["AT_VIE", new Map([["steel", { demand: 15 }]])],
      ["ES_MAD", new Map([["steel", { demand: 100 }]])],
    ]);

    const result = coordinateGroupMarket(f, local, demand);
    expect(result.receipts.map((r) => [r.buyerSectorId, r.units])).toEqual([
      ["bb_vie", 15],
      ["bb_mad", 60],
    ]);
    expect(result.reservedBySeller.get("ss_ab")).toBeCloseTo(75);

    // Tighten ES_MAD buyer need to 80 so total demand (15 + 80 = 95) exceeds ss_ab's 80 free units.
    f.buyers[1].requiredUnits = 80;
    const capped = coordinateGroupMarket(f, local, demand);
    expect(capped.receipts.map((r) => [r.buyerSectorId, r.units])).toEqual([
      ["bb_vie", 15],
      ["bb_mad", 65],
    ]);
    expect(capped.reservedBySeller.get("ss_ab")).toBeCloseTo(80);

    // Cash cap across slices (includes freight on slice 1 before slice 2).
    f.members[1].cashAvailableAnchor = 100;
    const cashCapped = coordinateGroupMarket(f, local, demand);
    expect(cashCapped.spendByBuyer.get("b")!).toBeLessThanOrEqual(100 + 1e-6);
    expect(cashCapped.reservedBySeller.get("ss_ab")!).toBeLessThan(80);
  });
});
