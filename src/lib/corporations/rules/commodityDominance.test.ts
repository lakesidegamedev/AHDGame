import { describe, expect, it } from "vitest";
import { computeBuildCost, CAPACITY_ANCHOR_YEAR } from "@/lib/constants/capacityEconomy";
import { SECTOR_SUPPLY } from "@/lib/constants/commodities";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import {
  COMMODITY_DOMINANCE_MULT_AT_DOUBLE,
  DUMPING_GUARD_SOLD_SHARE,
  commodityDominanceMarket,
  commodityDominanceMultiplier,
  commodityDominanceRatio,
  dominanceMultiplierForOrder,
  guardedPricingPosture,
  isDumpingGuarded,
  type CommodityDominanceSector,
} from "./commodityDominance";

describe("commodity dominance ramp", () => {
  it("is 1x up to half of world demand", () => {
    expect(commodityDominanceMultiplier(0)).toBe(1);
    expect(commodityDominanceMultiplier(0.25)).toBe(1);
    expect(commodityDominanceMultiplier(0.5)).toBe(1);
  });

  it("hits the named anchors", () => {
    expect(commodityDominanceMultiplier(0.75)).toBe(1);
    expect(commodityDominanceMultiplier(1)).toBe(1);
    expect(commodityDominanceMultiplier(1.5)).toBeCloseTo(
      1 + (COMMODITY_DOMINANCE_MULT_AT_DOUBLE - 1) * 0.5,
      10
    );
    expect(commodityDominanceMultiplier(2)).toBe(COMMODITY_DOMINANCE_MULT_AT_DOUBLE);
  });

  it("keeps growing gently beyond double demand", () => {
    const at3 = commodityDominanceMultiplier(3);
    const at4 = commodityDominanceMultiplier(4);
    const at5 = commodityDominanceMultiplier(5);
    expect(at3).toBeGreaterThan(COMMODITY_DOMINANCE_MULT_AT_DOUBLE);
    expect(at5).toBeGreaterThan(at4);
    expect(at4 - at3).toBeLessThan(at5 - at4);
  });

  it("is monotone and continuous across segment joins", () => {
    let prev = 1;
    for (let r = 0; r <= 6; r += 0.01) {
      const m = commodityDominanceMultiplier(r);
      expect(m).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = m;
    }
    expect(commodityDominanceMultiplier(1.0000001)).toBeCloseTo(1, 4);
    expect(commodityDominanceMultiplier(2.0000001)).toBeCloseTo(
      COMMODITY_DOMINANCE_MULT_AT_DOUBLE,
      4
    );
  });

  it("treats junk input as no toll", () => {
    expect(commodityDominanceMultiplier(Number.NaN)).toBe(1);
    expect(commodityDominanceMultiplier(-3)).toBe(1);
  });
});

const baseInputs = {
  sectorType: "retail" as const,
  units: 100,
  strategyId: null,
  year: CAPACITY_ANCHOR_YEAR,
  preset: "2019-default",
  eraUnitScale: 1,
  marketSharePercent: 0,
  nationalMarketSharePercent: 0,
  primeRate: 0,
  acumen: NEUTRAL_STAT,
  hostCostOfLivingIndex: null,
  founding: false,
};

describe("computeBuildCost with the commodity toll", () => {
  it("quotes a firm at 5x world demand with modest congestion above a small firm", () => {
    const small = computeBuildCost({ ...baseInputs, commodityDominanceRatio: 0.1 });
    const huge = computeBuildCost({ ...baseInputs, commodityDominanceRatio: 5 });
    expect(huge.totalAnchor / small.totalAnchor).toBeGreaterThan(2);
    expect(huge.dominanceMultiplier).toBeGreaterThan(2);
    expect(huge.commodityDominanceMultiplier).toBe(huge.dominanceMultiplier);
  });

  it("leaves a small firm exactly as before", () => {
    const before = computeBuildCost(baseInputs);
    const small = computeBuildCost({ ...baseInputs, commodityDominanceRatio: 0.4 });
    expect(small).toEqual(before);
    expect(small.commodityDominanceMultiplier).toBe(1);
  });

  it("uses the harsher of the local and commodity tolls, with no density or shield discount", () => {
    const local = computeBuildCost({
      ...baseInputs,
      marketSharePercent: 100,
      competitorCount: 0,
    });
    expect(local.dominanceMultiplier).toBeLessThan(3);
    const both = computeBuildCost({
      ...baseInputs,
      marketSharePercent: 100,
      competitorCount: 0,
      techDominanceShield: 0.9,
      commodityDominanceRatio: 5,
    });
    expect(both.dominanceMultiplier).toBeCloseTo(commodityDominanceMultiplier(5), 6);
  });

  it("prices an order by the ratio after it lands", () => {
    const models = [
      {
        commodity: "food",
        label: "Food",
        demandUnits: 1000,
        potentialUnits: 400,
        yieldPerUnit: 1,
      },
    ];
    expect(dominanceMultiplierForOrder({ localMultiplier: 1, models, units: 50 })).toBe(1);
    expect(dominanceMultiplierForOrder({ localMultiplier: 1, models, units: 600 })).toBe(1);
    expect(dominanceMultiplierForOrder({ localMultiplier: 1, models, units: 1100 })).toBeCloseTo(
      commodityDominanceMultiplier(1.5),
      10
    );
    expect(dominanceMultiplierForOrder({ localMultiplier: 6, models, units: 1100 })).toBe(6);
  });
});

describe("commodityDominanceRatio", () => {
  const commodity = SECTOR_SUPPLY.agriculture![0].commodity;
  const sector = (id: string, capitalStock: number, queuedUnits = 0): CommodityDominanceSector => ({
    _id: id,
    sectorType: "agriculture",
    capitalStock,
    queuedUnits,
    strategyId: null,
  });

  it("counts owned capacity, queued units and the new order", () => {
    const sectors = [sector("a", 100), sector("b", 50, 25)];
    const args = {
      sectors,
      commodities: [commodity],
      targetSectorId: "a",
      isNatcorp: false,
      turn: 10,
      demandOf: () => 1,
    };
    const none = commodityDominanceRatio({ ...args, extraUnits: 0 });
    const more = commodityDominanceRatio({ ...args, extraUnits: 100 });
    expect(none.commodity).toBe(commodity);
    expect(none.ratio).toBeGreaterThan(0);
    // 150 owned + 25 queued, then +100 on the target sector.
    expect(more.ratio / none.ratio).toBeCloseTo(275 / 175, 6);
  });

  it("skips commodities with no known demand", () => {
    const result = commodityDominanceRatio({
      sectors: [sector("a", 1e9)],
      commodities: [commodity],
      targetSectorId: "a",
      extraUnits: 1e9,
      isNatcorp: false,
      turn: 10,
      demandOf: () => null,
    });
    expect(result).toEqual({ ratio: 0, commodity: null });
  });
});

describe("dumping guard", () => {
  it("guards a firm above half of world supply only", () => {
    expect(DUMPING_GUARD_SOLD_SHARE).toBe(0.5);
    expect(isDumpingGuarded(65, 100)).toBe(true);
    expect(isDumpingGuarded(50, 100)).toBe(false);
    expect(isDumpingGuarded(10, 100)).toBe(false);
    expect(isDumpingGuarded(10, 0)).toBe(false);
  });

  it("passes negative posture through so dominant firms may wage price wars", () => {
    expect(guardedPricingPosture(-0.2, true)).toBe(-0.2);
    expect(guardedPricingPosture(0.15, true)).toBe(0.15);
    expect(guardedPricingPosture(-0.2, false)).toBe(-0.2);
  });
});

describe("commodityDominanceRatio for goods sold only where they are made", () => {
  const logistics = (id: string, stateId: string, capitalStock: number) =>
    ({
      _id: id,
      sectorType: "logistics",
      capitalStock,
      queuedUnits: 0,
      strategyId: null,
      stateId,
    }) as CommodityDominanceSector;
  const base = {
    commodities: ["freight" as const],
    targetSectorId: "tx",
    targetStateId: "TX",
    extraUnits: 0,
    isNatcorp: false,
    turn: 10,
  };

  it("measures freight against the target state and counts only capacity there", () => {
    const sectors = [logistics("tx", "TX", 100), logistics("ca", "CA", 100_000)];
    const tiny = commodityDominanceRatio({
      ...base,
      sectors: [logistics("tx", "TX", 100)],
      demandOf: () => 1,
    });
    const local = commodityDominanceRatio({
      ...base,
      sectors,
      // World demand is tiny next to the firm's idle fleet elsewhere: the old
      // reading charged the TX build for the CA capacity.
      demandOf: () => 1,
      stateDemandOf: (_c, stateId) => (stateId === "TX" ? 1 : null),
    });
    expect(local.commodity).toBe("freight");
    // Only the TX sector counts: same ratio as a firm that owns TX alone.
    expect(local.ratio).toBeCloseTo(tiny.ratio, 9);
    const world = commodityDominanceRatio({ ...base, sectors, demandOf: () => 1 });
    expect(world.ratio).toBeGreaterThan(local.ratio * 100);
  });

  it("falls back to world demand when the state has no reading", () => {
    const sectors = [logistics("tx", "TX", 100), logistics("ca", "CA", 100)];
    const fallback = commodityDominanceRatio({
      ...base,
      sectors,
      demandOf: () => 10,
      stateDemandOf: () => null,
    });
    const world = commodityDominanceRatio({ ...base, sectors, demandOf: () => 10 });
    expect(fallback.ratio).toBeCloseTo(world.ratio, 9);
  });

  it("keeps remote services on world demand", () => {
    expect(
      commodityDominanceMarket({
        commodity: "consulting_services",
        targetStateId: "TX",
        worldDemand: 500,
        stateDemand: 5,
      })
    ).toEqual({ demand: 500, stateId: null });
    expect(
      commodityDominanceMarket({
        commodity: "freight",
        targetStateId: "TX",
        worldDemand: 500,
        stateDemand: 5,
      })
    ).toEqual({ demand: 5, stateId: "TX" });
    expect(
      commodityDominanceMarket({
        commodity: "freight",
        targetStateId: "TX",
        worldDemand: 500,
        stateDemand: 0,
      })
    ).toBeNull();
  });
});

describe("commodityDominanceRatio for country-booked services (ticket 1787)", () => {
  const logistics = (id: string, stateId: string, countryId: string, capitalStock: number) =>
    ({
      _id: id,
      sectorType: "logistics",
      capitalStock,
      queuedUnits: 0,
      strategyId: null,
      stateId,
      countryId,
    }) as CommodityDominanceSector;
  const base = {
    commodities: ["freight" as const],
    targetSectorId: "az",
    targetStateId: "AZ",
    targetCountryId: "US",
    extraUnits: 0,
    isNatcorp: false,
    turn: 10,
    demandOf: () => 100_000,
    stateDemandOf: () => 168,
  };

  it("measures freight against its country's demand, counting the firm's fleet in that country", () => {
    const sectors = [
      logistics("az", "AZ", "US", 100),
      logistics("tx", "TX", "US", 100),
      logistics("on", "ON", "CA", 100_000),
    ];
    const state = commodityDominanceRatio({ ...base, sectors });
    const country = commodityDominanceRatio({
      ...base,
      sectors,
      countryDemandOf: (_c, countryId) => (countryId === "US" ? 16_800 : null),
    });
    const usOnly = commodityDominanceRatio({
      ...base,
      sectors: sectors.slice(0, 2),
      countryDemandOf: () => 16_800,
    });
    // Both US sites count; the Canadian fleet does not.
    expect(country.ratio).toBeCloseTo(usOnly.ratio, 9);
    // 100x the demand: a toll that read 45x in one state reads 1x across the country.
    expect(country.ratio).toBeLessThan(state.ratio / 40);
  });

  it("books all domestic services on the country book when country demand exists, falling back to state when missing", () => {
    expect(
      commodityDominanceMarket({
        commodity: "healthcare_services",
        targetStateId: "AZ",
        worldDemand: 500,
        stateDemand: 5,
        targetCountryId: "US",
        countryDemand: 400,
      })
    ).toEqual({ demand: 400, stateId: null, countryId: "US" });
    expect(
      commodityDominanceMarket({
        commodity: "construction_services",
        targetStateId: "AZ",
        worldDemand: 500,
        stateDemand: 5,
        targetCountryId: "US",
        countryDemand: 400,
      })
    ).toEqual({ demand: 400, stateId: null, countryId: "US" });
    expect(
      commodityDominanceMarket({
        commodity: "freight",
        targetStateId: "AZ",
        worldDemand: 500,
        stateDemand: 5,
        targetCountryId: "US",
        countryDemand: null,
      })
    ).toEqual({ demand: 5, stateId: "AZ" });
  });
});

describe("commodity dominance ramp: sole provider in a short market", () => {
  it("charges nothing while potential output stays at or below market demand", () => {
    for (const ratio of [0.51, 0.75, 0.9, 1]) {
      expect(commodityDominanceMultiplier(ratio)).toBe(1);
    }
  });
});
