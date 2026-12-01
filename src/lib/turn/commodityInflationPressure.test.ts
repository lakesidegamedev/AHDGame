import { describe, expect, it } from "vitest";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import {
  buildCommodityPressureSnapshots,
  commodityPressureForCountry,
  type CommodityPressureSnapshot,
} from "./commodityInflationPressure";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { CommodityPriceHistory } from "@/lib/db/types/commodityPriceHistory";

function makeDoc(commodity: string, price: number, basePrice = 10): CommodityPrice {
  return {
    commodity,
    basePrice,
    nationalPrices: { US: price },
    turn: 100,
  } as unknown as CommodityPrice;
}

function makeHistory(commodity: string, turn: number, price: number): CommodityPriceHistory {
  return {
    commodity,
    turn,
    nationalPrices: { US: price },
  } as unknown as CommodityPriceHistory;
}

describe("commodityInflationPressure", () => {
  it("blends 12-turn and 24-turn lookbacks 50/50 when both windows exist", () => {
    // Prices rose from 100 at T76 to 120 at T88, then fell back to 110 at T100:
    // 24t annualized: (110/100)^2 - 1 = +21.0%
    // 12t annualized: (110/120)^4 - 1 = -29.38%
    // Blended 50/50 turns negative immediately (~ -4.19%), rather than staying +21%.
    const snapshots = buildCommodityPressureSnapshots(
      [makeDoc("steel", 110), makeDoc("oil", 110)],
      [makeHistory("steel", 100, 110), makeHistory("oil", 100, 110)],
      [makeHistory("steel", 76, 100), makeHistory("oil", 76, 100)],
      24,
      [makeHistory("steel", 88, 120), makeHistory("oil", 88, 120)],
      12
    );

    const expected24 = Math.pow(110 / 100, 2) - 1;
    const expected12 = Math.pow(110 / 120, 4) - 1;
    expect(commodityPressureForCountry(snapshots, "US")).toBeCloseTo(
      0.5 * expected12 + 0.5 * expected24,
      5
    );
  });

  it("stays immune to a single 100x runaway staple (food or rare_earth) via weighted median", () => {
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

  it("produces negative pressure when broad commodities fall despite elevated price levels", () => {
    // 17 commodities falling -20%/yr (half-year factor sqrt(0.8)), 10 rising +5%/yr,
    // all sitting far above frozen seed basePrice.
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
    // Household staples (food, real_estate, consumer_goods, healthcare, energy) fall -20%/yr
    // while non-household raw materials (steel, iron, coal, oil, timber, rare_earth, ordnance,
    // fertilizers) stay flat at 0%/yr.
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

    // Unweighted median of 10 falling + 11 flat is 0%, while household weighted median is -20%,
    // so the 50/50 blend reads -10%/yr instead of missing the consumer basket drop.
    expect(commodityPressureForCountry(snapshots, "US")).toBeCloseTo(-0.1, 4);
  });
});
