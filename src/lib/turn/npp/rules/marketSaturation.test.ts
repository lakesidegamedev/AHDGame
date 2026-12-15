import { describe, it, expect } from "vitest";
import {
  buildMarketSaturationIndex,
  isMarketSaturated,
  isStuckAtThrottleFloor,
  marketSaturationOf,
  NPP_FLOOR_MOTHBALL_TURNS,
  NPP_SATURATED_MARKET_THROTTLE,
  canFoundAsBuilder,
  cellUnmetDemandUnits,
  foundingUnmetSizing,
  NPP_FOUNDING_UNMET_SHARE,
  depositBoundSupplyMix,
  extractionDemandBoundUnits,
} from "./marketSaturation";
import { NPP_GROWTH_MIN_THROTTLE } from "../nppCorporationTuning";

const plant = (over: Record<string, unknown> = {}) => ({
  stateId: "TN",
  sectorType: "logistics",
  capitalStock: 100,
  demandThrottleFactor: 1,
  ...over,
});

describe("marketSaturationOf", () => {
  it("is the capacity-weighted throttle of the cell", () => {
    const index = buildMarketSaturationIndex([
      plant({ capitalStock: 300, demandThrottleFactor: 0.1 }),
      plant({ capitalStock: 100, demandThrottleFactor: 0.9 }),
    ]);
    expect(marketSaturationOf(index, { stateId: "TN", sectorType: "logistics" })).toBeCloseTo(
      0.3,
      10
    );
  });

  it("counts mothballed capacity at zero when active capacity is present", () => {
    const index = buildMarketSaturationIndex([
      plant({ capitalStock: 100, demandThrottleFactor: 1 }),
      plant({ capitalStock: 100, demandThrottleFactor: 1, mothballed: true }),
    ]);
    expect(marketSaturationOf(index, { stateId: "TN", sectorType: "logistics" })).toBeCloseTo(
      0.5,
      10
    );
  });

  it("returns null when a cell has only mothballed capacity and zero active supply", () => {
    const index = buildMarketSaturationIndex([
      plant({ stateId: "WY", sectorType: "financial", capitalStock: 100, mothballed: true }),
      plant({ stateId: "WY", sectorType: "financial", capitalStock: 50, mothballed: true }),
    ]);
    expect(marketSaturationOf(index, { stateId: "WY", sectorType: "financial" })).toBeNull();
    expect(isMarketSaturated(marketSaturationOf(index, { stateId: "WY", sectorType: "financial" }))).toBe(
      false
    );
  });

  it("has no evidence without capacity carrying a reading", () => {
    const index = buildMarketSaturationIndex([
      plant({ capitalStock: 0, demandThrottleFactor: 0.1 }),
      plant({ demandThrottleFactor: null }),
    ]);
    expect(marketSaturationOf(index, { stateId: "TN", sectorType: "logistics" })).toBeNull();
    expect(marketSaturationOf(index, { stateId: "ME", sectorType: "logistics" })).toBeNull();
  });

  it("judges a plant on its rivals when excluding itself", () => {
    const self = plant({ capitalStock: 900, mothballed: true });
    const index = buildMarketSaturationIndex([self, plant({ demandThrottleFactor: 0.9 })]);
    expect(marketSaturationOf(index, self)).toBeCloseTo(0.09, 10);
    expect(marketSaturationOf(index, self, self)).toBeCloseTo(0.9, 10);
    const alone = buildMarketSaturationIndex([self]);
    expect(marketSaturationOf(alone, self, self)).toBeNull();
  });
});

describe("isMarketSaturated", () => {
  it("blocks any demand-limited cell and never on missing evidence", () => {
    expect(isMarketSaturated(0.3)).toBe(true);
    // A cell idle retirement has settled at 1 / (1 + 0.25) is full, not open.
    expect(isMarketSaturated(0.8)).toBe(true);
    // Plants selling 90% of capacity are demand-limited: no room for a new one.
    expect(isMarketSaturated(NPP_GROWTH_MIN_THROTTLE)).toBe(true);
    expect(isMarketSaturated(NPP_SATURATED_MARKET_THROTTLE)).toBe(false);
    expect(isMarketSaturated(1)).toBe(false);
    expect(isMarketSaturated(null)).toBe(false);
    expect(isMarketSaturated(Number.NaN)).toBe(false);
  });
});

describe("isStuckAtThrottleFloor", () => {
  it("needs both a deep throttle and the sustained streak", () => {
    expect(
      isStuckAtThrottleFloor({
        demandThrottleFactor: 0.1,
        demandIdleTurns: NPP_FLOOR_MOTHBALL_TURNS,
      })
    ).toBe(true);
    expect(
      isStuckAtThrottleFloor({
        demandThrottleFactor: 0.1,
        demandIdleTurns: NPP_FLOOR_MOTHBALL_TURNS - 1,
      })
    ).toBe(false);
    expect(isStuckAtThrottleFloor({ demandThrottleFactor: 0.3, demandIdleTurns: 50 })).toBe(false);
    expect(isStuckAtThrottleFloor({ demandThrottleFactor: 0.1 })).toBe(false);
  });
});

describe("cellUnmetDemandUnits", () => {
  it("reads the gap in sector units across the output mix", () => {
    const units = cellUnmetDemandUnits({
      supplyMix: { advertising: 1 },
      gapFor: () => 400,
    });
    expect(units).toBeCloseTo(400, 6);
  });

  it("is zero for a balanced or glutted cell", () => {
    expect(cellUnmetDemandUnits({ supplyMix: { advertising: 1 }, gapFor: () => 0 })).toBe(0);
  });

  it("is null when no leg can be read, so it never caps", () => {
    expect(cellUnmetDemandUnits({ supplyMix: { advertising: 1 }, gapFor: () => null })).toBeNull();
  });

  it("founding share leaves room for a second entrant", () => {
    expect(NPP_FOUNDING_UNMET_SHARE).toBeLessThan(1);
  });
});

describe("cellUnmetDemandUnits max aggregate", () => {
  it("reads the deepest leg so a balanced co-product cannot dilute it", () => {
    const gapFor = (c: string) => (c === "freight" ? 1000 : 0);
    const mix = { freight: 1, consulting_services: 1 };
    const mean = cellUnmetDemandUnits({ supplyMix: mix, gapFor })!;
    const max = cellUnmetDemandUnits({ supplyMix: mix, gapFor, aggregate: "max" })!;
    expect(max).toBeGreaterThan(mean);
  });
});

describe("foundingUnmetSizing", () => {
  it("caps at half the gap and enters only when that covers a starter", () => {
    expect(foundingUnmetSizing({ unmetUnits: 300, starterUnits: 100 })).toEqual({
      sizeCap: 300 * NPP_FOUNDING_UNMET_SHARE,
      blocksEntry: false,
    });
    // 150 unmet: half is 75, under one 100-unit starter, so no entry (no floor-up).
    expect(foundingUnmetSizing({ unmetUnits: 150, starterUnits: 100 }).blocksEntry).toBe(true);
  });
  it("allows one starter facility in an uncovered cell when the full gap covers it", () => {
    expect(foundingUnmetSizing({ unmetUnits: 150, starterUnits: 100, uncovered: true })).toEqual({
      sizeCap: 100,
      blocksEntry: false,
    });
    expect(foundingUnmetSizing({ unmetUnits: 80, starterUnits: 100, uncovered: true }).blocksEntry).toBe(
      true
    );
  });
  it("never caps or blocks without a reading", () => {
    expect(foundingUnmetSizing({ unmetUnits: null, starterUnits: 100 })).toEqual({
      sizeCap: Number.POSITIVE_INFINITY,
      blocksEntry: false,
    });
  });
});

describe("canFoundAsBuilder", () => {
  const base = { ceoType: "npp", autopilotRun: false, liquidCapital: 100, strategyId: "expand" };
  it("counts a cash-positive NPP whose strategy founds", () => {
    expect(canFoundAsBuilder(base)).toBe(true);
    expect(canFoundAsBuilder({ ...base, strategyId: "pivot" })).toBe(true);
    expect(canFoundAsBuilder({ ...base, strategyId: null })).toBe(true);
  });
  it("counts a player autopilot corp", () => {
    expect(canFoundAsBuilder({ ...base, ceoType: "character", autopilotRun: true })).toBe(true);
  });
  it("skips corps that cannot enter", () => {
    expect(canFoundAsBuilder({ ...base, liquidCapital: 0 })).toBe(false);
    expect(canFoundAsBuilder({ ...base, strategyId: "defend" })).toBe(false);
    expect(canFoundAsBuilder({ ...base, suspended: true })).toBe(false);
    expect(canFoundAsBuilder({ ...base, ceoType: "character" })).toBe(false);
  });
});

describe("funded world saturation reads sell-through", () => {
  const EPOCH = "epoch-1";
  const receipt = (offered: number, sold: number, worldEpoch = EPOCH) => ({
    worldEpoch,
    capacityUnits: 100,
    offeredUnits: offered,
    soldUnits: sold,
  });
  const cell = { stateId: "TN", sectorType: "logistics" };

  it("does not read a sold-out, input-starved cell as saturated", () => {
    // Inputs hold the plants at a quarter of nameplate; every unit made sells.
    const sectors = [
      plant({ demandThrottleFactor: 0.25, producerSettlement: receipt(25, 25) }),
      plant({ demandThrottleFactor: 0.2, producerSettlement: receipt(20, 20) }),
    ];
    expect(isMarketSaturated(marketSaturationOf(buildMarketSaturationIndex(sectors), cell))).toBe(
      true
    );
    const funded = buildMarketSaturationIndex(sectors, EPOCH);
    expect(marketSaturationOf(funded, cell)).toBe(1);
    expect(isMarketSaturated(marketSaturationOf(funded, cell))).toBe(false);
  });

  it("still reads unsold output as saturation", () => {
    const funded = buildMarketSaturationIndex(
      [plant({ demandThrottleFactor: 0.5, producerSettlement: receipt(100, 50) })],
      EPOCH
    );
    expect(marketSaturationOf(funded, cell)).toBeCloseTo(0.5, 10);
    expect(isMarketSaturated(marketSaturationOf(funded, cell))).toBe(true);
  });

  it("gives no evidence without a receipt from this world", () => {
    const funded = buildMarketSaturationIndex(
      [
        plant({ demandThrottleFactor: 0.1 }),
        plant({ demandThrottleFactor: 0.1, producerSettlement: receipt(100, 10, "old") }),
        plant({ demandThrottleFactor: 0, producerSettlement: receipt(0, 0) }),
      ],
      EPOCH
    );
    expect(marketSaturationOf(funded, cell)).toBeNull();
  });

  it("excludes the deciding plant on the same reading", () => {
    const own = plant({ demandThrottleFactor: 0.1, producerSettlement: receipt(100, 10) });
    const funded = buildMarketSaturationIndex(
      [own, plant({ demandThrottleFactor: 0.25, producerSettlement: receipt(25, 25) })],
      EPOCH
    );
    expect(marketSaturationOf(funded, cell, own, EPOCH)).toBe(1);
  });

  it("floor mothballing judges sell-through, not sold over capacity", () => {
    const starved = {
      demandThrottleFactor: 0.1,
      demandIdleTurns: NPP_FLOOR_MOTHBALL_TURNS,
      producerSettlement: receipt(10, 10),
    };
    expect(isStuckAtThrottleFloor(starved)).toBe(true);
    expect(isStuckAtThrottleFloor(starved, EPOCH)).toBe(false);
    expect(
      isStuckAtThrottleFloor({ ...starved, producerSettlement: receipt(100, 10) }, EPOCH)
    ).toBe(true);
  });
});

describe("depositBoundSupplyMix", () => {
  const mix = { iron: 0.4, coal: 0.3, timber: 0.05 } as const;
  const headroom = (stateId: string, resource: string) =>
    stateId === "MN" && (resource === "iron" || resource === "coal") ? 1 : 0;

  it("keeps only the resources an extraction state still holds", () => {
    expect(
      depositBoundSupplyMix(mix, { stateId: "MN", sectorType: "extraction" }, headroom)
    ).toEqual({ iron: 0.4, coal: 0.3 });
    expect(
      depositBoundSupplyMix(mix, { stateId: "KS", sectorType: "extraction" }, headroom)
    ).toEqual({});
  });

  it("leaves other sectors and unwired worlds alone", () => {
    expect(depositBoundSupplyMix(mix, { stateId: "KS", sectorType: "retail" }, headroom)).toBe(mix);
    expect(depositBoundSupplyMix(mix, { stateId: "KS", sectorType: "extraction" }, undefined)).toBe(
      mix
    );
  });
});

describe("extractionDemandBoundUnits", () => {
  it("bounds the deposit step by unmet demand, never raises it", () => {
    expect(extractionDemandBoundUnits(100, 40.9)).toBe(40);
    expect(extractionDemandBoundUnits(100, 400)).toBe(100);
  });

  it("allows no growth when nothing the mine sells is short", () => {
    expect(extractionDemandBoundUnits(100, 0)).toBe(0);
    expect(extractionDemandBoundUnits(100, Number.NaN)).toBe(0);
  });

  it("leaves the deposit step alone when no demand signal is wired", () => {
    expect(extractionDemandBoundUnits(100, null)).toBe(100);
  });
});
