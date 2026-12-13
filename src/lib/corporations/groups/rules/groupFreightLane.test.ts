import { describe, it, expect } from "vitest";
import { coordinateGroupBook, groupSupplyLaneQuote } from "./marketCoordination";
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
