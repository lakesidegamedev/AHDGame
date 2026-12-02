import { describe, expect, it } from "vitest";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import {
  buildCommodityPressureSnapshots,
  commodityPressureForCountry,
  type CommodityPressureSnapshot,
} from "./commodityInflationPressure";

function makeDoc(commodity: string, price: number) {
  return {
    commodity,
    nationalPrices: { US: price },
    turn: 100,
  };
}

function makeHistory(commodity: string, price: number) {
  return {
    commodity,
    nationalPrices: { US: price },
  };
}

describe("commodityInflationPressure rules", () => {
  it("blends 12-turn and 24-turn lookbacks 50/50 when both windows exist", () => {
    // Prices rose from 100 at T76 to 120 at T88, then fell back to 110 at T100:
    // 24t annualized: (110/100)^2 - 1 = +21.0%
    // 12t annualized: (110/120)^4 - 1 = -29.38%
    // Blended 50/50 turns negative immediately (~ -4.19%), rather than staying +21%.
    const snapshots = buildCommodityPressureSnapshots(
      [makeDoc("steel", 110), makeDoc("oil", 110)],
      [makeHistory("steel", 110), makeHistory("oil", 110)],
      [makeHistory("steel", 100), makeHistory("oil", 100)],
      24,
      [makeHistory("steel", 120), makeHistory("oil", 120)],
      12
    );

    const expected24 = Math.pow(110 / 100, 2) - 1;
    const expected12 = Math.pow(110 / 120, 4) - 1;
    expect(commodityPressureForCountry(snapshots, "US")).toBeCloseTo(
      0.5 * expected12 + 0.5 * expected24,
      5
    );
  });

  it("stays immune to a single 100x runaway staple (food or rare_earth) across the full basket", () => {
    for (const runaway of ["food", "energy", "rare_earth"] as const) {
      const snapshots: CommodityPressureSnapshot[] = COMMODITY_TYPES.map((commodity) => ({
        commodity,
        nationalPrices: { US: commodity === runaway ? 10_000 : 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      }));
      expect(commodityPressureForCountry(snapshots, "US")).toBeCloseTo(0, 6);
    }
  });

  it("prevents a single staple from dominating when only partial price history exists", () => {
    // Case 1: Only one household staple (food) has history alongside 8 flat industrial goods.
    // Without the partial-history weight guard, food would be 100% of the household sub-basket
    // and inject 0.5 * +200% = +100%/yr (+3.00 pp).
    const singleStaple: CommodityPressureSnapshot[] = [
      {
        commodity: "food",
        nationalPrices: { US: 10_000 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      ...["steel", "iron", "coal", "oil", "timber", "rare_earth", "ordnance", "fertilizers"].map(
        (commodity) => ({
          commodity,
          nationalPrices: { US: 100 },
          priorNationalPrices: { US: 100 },
          lookbackTurns: 24,
        })
      ),
    ];
    expect(commodityPressureForCountry(singleStaple, "US")).toBeCloseTo(0, 6);

    // Case 2: Three household staples exist, but food (0.14) carries 87.5% of the present
    // household weight alongside chemicals (0.01) and plastics (0.01). Because maxWeight >= 50%
    // of total present household weight, it falls back to the unweighted median (0.00).
    const topHeavyPartial: CommodityPressureSnapshot[] = [
      {
        commodity: "food",
        nationalPrices: { US: 10_000 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      {
        commodity: "chemicals",
        nationalPrices: { US: 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      {
        commodity: "plastics",
        nationalPrices: { US: 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      ...["steel", "iron", "coal", "oil", "timber"].map((commodity) => ({
        commodity,
        nationalPrices: { US: 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      })),
    ];
    expect(commodityPressureForCountry(topHeavyPartial, "US")).toBeCloseTo(0, 6);

    // Case 3: Broad partial household history where no staple reaches 50% of present weight
    // (food 0.14, real_estate_services 0.13, consumer_goods 0.11, healthcare_services 0.07):
    // weighted median stays 0 even when food spikes 100x.
    const balancedPartial: CommodityPressureSnapshot[] = [
      {
        commodity: "food",
        nationalPrices: { US: 10_000 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      {
        commodity: "real_estate_services",
        nationalPrices: { US: 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      {
        commodity: "consumer_goods",
        nationalPrices: { US: 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
      {
        commodity: "healthcare_services",
        nationalPrices: { US: 100 },
        priorNationalPrices: { US: 100 },
        lookbackTurns: 24,
      },
    ];
    expect(commodityPressureForCountry(balancedPartial, "US")).toBeCloseTo(0, 6);
  });

  it("produces negative pressure when broad commodities fall despite elevated price levels", () => {
    const rising = new Set([
      "network_services",
      "real_estate_services",
      "healthcare_services",
      "construction_services",
      "food",
      "fertilizers",
      "ordnance",
      "consumer_goods",
      "pharmaceuticals",
      "software",
    ]);
    const snapshots: CommodityPressureSnapshot[] = COMMODITY_TYPES.map((commodity) => {
      const prior = 300;
      const factor = rising.has(commodity) ? Math.sqrt(1.05) : Math.sqrt(0.8);
      return {
        commodity,
        nationalPrices: { US: prior * factor },
        priorNationalPrices: { US: prior },
        lookbackTurns: 24,
      };
    });

    const pressure = commodityPressureForCountry(snapshots, "US");
    expect(pressure).toBeLessThan(-0.05);
    expect(pressure).toBeGreaterThan(-0.25);
  });

  it("weights household staples alongside the all-commodity median", () => {
    const fallingHousehold = new Set([
      "food",
      "real_estate_services",
      "consumer_goods",
      "healthcare_services",
      "energy",
      "vehicles",
      "electronics",
      "network_services",
      "financial_services",
      "pharmaceuticals",
    ]);
    const commodities = [
      ...fallingHousehold,
      "steel",
      "iron",
      "coal",
      "oil",
      "timber",
      "rare_earth",
      "ordnance",
      "fertilizers",
      "chemicals",
      "plastics",
      "building_materials",
    ];
    const snapshots: CommodityPressureSnapshot[] = commodities.map((commodity) => ({
      commodity,
      nationalPrices: { US: fallingHousehold.has(commodity) ? 100 * Math.sqrt(0.8) : 100 },
      priorNationalPrices: { US: 100 },
      lookbackTurns: 24,
    }));

    expect(commodityPressureForCountry(snapshots, "US")).toBeCloseTo(-0.1, 4);
  });
});
