import { describe, expect, it } from "vitest";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import {
  buildCommodityPressureSnapshots,
  commodityPressureForCountry,
  commodityShortagePressureForCountry,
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

  describe("commodityShortagePressureForCountry (import-aware V2 shortages)", () => {
    it("reports zero shortage for open importers during a global tradable surplus", () => {
      // Mirrors live production: US produces most tradables; UK imports vehicles,
      // electronics, pharmaceuticals, and food from a surplus global market.
      const snapshots: CommodityPressureSnapshot[] = [
        {
          commodity: "vehicles",
          globalSupply: 344_562,
          globalDemand: 210_849,
          nationalSupply: { US: 337_531, UK: 14.08 },
          nationalDemand: { US: 120_581, UK: 1_870.34 },
          lookbackTurns: 24,
        },
        {
          commodity: "electronics",
          globalSupply: 18_426_241,
          globalDemand: 10_392_177,
          nationalSupply: { US: 17_000_000, UK: 1_148 },
          nationalDemand: { US: 5_780_000, UK: 93_036 },
          lookbackTurns: 24,
        },
        {
          commodity: "pharmaceuticals",
          globalSupply: 2_698_008,
          globalDemand: 1_686_724,
          nationalSupply: { US: 2_500_000, UK: 62.46 },
          nationalDemand: { US: 700_000, UK: 18_713 },
          lookbackTurns: 24,
        },
        {
          commodity: "food",
          globalSupply: 7_856_041,
          globalDemand: 8_044_416,
          nationalSupply: { US: 7_350_000, UK: 20_690 },
          nationalDemand: { US: 2_550_000, UK: 132_619 },
          lookbackTurns: 24,
        },
        {
          commodity: "coal",
          globalSupply: 5_867_863,
          globalDemand: 3_569_175,
          nationalSupply: { US: 1_000_000, UK: 500_000 },
          nationalDemand: { US: 1_820_000, UK: 60_000 },
          lookbackTurns: 24,
        },
      ];

      expect(commodityShortagePressureForCountry(snapshots, "UK")).toBe(0);
      expect(commodityShortagePressureForCountry(snapshots, "US")).toBe(0);
    });

    it("keeps non-tradable domestic service shortages country-scoped and guards domestic surpluses from global latent caps", () => {
      const snapshots: CommodityPressureSnapshot[] = [
        {
          commodity: "healthcare_services",
          globalSupply: 715_044,
          globalDemand: 993_322,
          latentShortageMultiple: 2.264,
          nationalSupply: { US: 640_885, UK: 3_558 },
          nationalDemand: { US: 188_820, UK: 7_733 },
          lookbackTurns: 24,
        },
        {
          commodity: "real_estate_services",
          globalSupply: 586_343,
          globalDemand: 952_256,
          nationalSupply: { US: 500_000, UK: 1_000 },
          nationalDemand: { US: 495_000, UK: 3_840 },
          lookbackTurns: 24,
        },
        {
          commodity: "construction_services",
          globalSupply: 516_104,
          globalDemand: 915_947,
          nationalSupply: { US: 468_549, UK: 789 },
          nationalDemand: { US: 233_048, UK: 2_175 },
          lookbackTurns: 24,
        },
        {
          commodity: "freight",
          globalSupply: 856_809,
          globalDemand: 829_275,
          nationalSupply: { US: 700_000, UK: 1_000 },
          nationalDemand: { US: 616_000, UK: 1_730 },
          lookbackTurns: 24,
        },
      ];

      // US has domestic surplus in all 4 local services and must not inherit global healthcare latentMultiple.
      expect(commodityShortagePressureForCountry(snapshots, "US")).toBe(0);
      // UK has real domestic shortages in all 4 non-tradable local services.
      expect(commodityShortagePressureForCountry(snapshots, "UK")).toBeGreaterThan(1.0);
    });

    it("registers embargo-induced tradable shortages without penalizing self-sufficient or symbolically embargoed countries", () => {
      const priceDocs = [
        {
          commodity: "vehicles",
          globalSupply: 344_562,
          globalDemand: 210_849,
          nationalSupply: { US: 337_531, RU: 101, UK: 14, JP: 5_000, BG: 100 },
          nationalDemand: { US: 120_581, RU: 3_489, UK: 1_870, JP: 4_000, BG: 50 },
          turn: 527,
        },
      ];
      const reachableBooks = {
        US: {
          vehicles: {
            supply: 337_531,
            domesticDemand: 120_581,
            imports: 0,
            exports: 88_000,
            blockedSupply: 0,
          },
        },
        RU: {
          // Cut off from US (98% of world supply) with zero imports and high domestic deficit.
          vehicles: {
            supply: 101,
            domesticDemand: 3_489,
            imports: 0,
            exports: 0,
            blockedSupply: 337_531,
          },
        },
        JP: {
          // Also embargoed by US, but domestically self-sufficient (5,000 >= 4,000).
          vehicles: {
            supply: 5_000,
            domesticDemand: 4_000,
            imports: 0,
            exports: 0,
            blockedSupply: 337_531,
          },
        },
        UK: {
          // Symbolically embargoed by tiny BG (0.03% of world supply), still open to US glut.
          vehicles: {
            supply: 14,
            domesticDemand: 1_870,
            imports: 1_856,
            exports: 0,
            blockedSupply: 100,
          },
        },
      };

      const snapshots = buildCommodityPressureSnapshots(
        priceDocs,
        [],
        [],
        24,
        undefined,
        undefined,
        reachableBooks
      );

      expect(commodityShortagePressureForCountry(snapshots, "US")).toBe(0);
      expect(commodityShortagePressureForCountry(snapshots, "UK")).toBe(0);
      expect(commodityShortagePressureForCountry(snapshots, "JP")).toBe(0);
      expect(commodityShortagePressureForCountry(snapshots, "RU")).toBeGreaterThan(1.5);
    });

    it("registers genuine global tradable shortages across open trading countries", () => {
      const snapshots: CommodityPressureSnapshot[] = [
        {
          commodity: "oil",
          globalSupply: 100_000,
          globalDemand: 250_000,
          nationalSupply: { US: 90_000, UK: 5_000 },
          nationalDemand: { US: 80_000, UK: 40_000 },
          lookbackTurns: 24,
        },
        {
          commodity: "food",
          globalSupply: 100_000,
          globalDemand: 140_000,
          latentShortageMultiple: 2.4,
          nationalSupply: { US: 90_000, UK: 1_000 },
          nationalDemand: { US: 60_000, UK: 10_000 },
          lookbackTurns: 24,
        },
      ];

      const us = commodityShortagePressureForCountry(snapshots, "US");
      const uk = commodityShortagePressureForCountry(snapshots, "UK");
      expect(us).toBeGreaterThan(1.0);
      expect(uk).toBeCloseTo(us, 6);
    });

    it("falls back to national balances when legacy trade books omit domesticDemand", () => {
      // Embargoed self-sufficient country without domesticDemand still receives domestic relief;
      // embargoed deficit country without domesticDemand still registers the shortage.
      const embargoSnapshots: CommodityPressureSnapshot[] = [
        {
          commodity: "vehicles",
          globalSupply: 344_562,
          globalDemand: 210_849,
          nationalSupply: { JP: 5_000, RU: 101 },
          nationalDemand: { JP: 4_000, RU: 3_489 },
          reachableBooks: {
            JP: { supply: 5_000, imports: 0, exports: 0, blockedSupply: 337_531 },
            RU: { supply: 101, imports: 0, exports: 0, blockedSupply: 337_531 },
          },
          lookbackTurns: 24,
        },
      ];

      expect(commodityShortagePressureForCountry(embargoSnapshots, "JP")).toBe(0);
      expect(commodityShortagePressureForCountry(embargoSnapshots, "RU")).toBeGreaterThan(1.5);

      // Without globalSupply or domesticDemand, falls back to national balance rather than understating.
      const noGlobalSnapshots: CommodityPressureSnapshot[] = [
        {
          commodity: "vehicles",
          nationalSupply: { RU: 100 },
          nationalDemand: { RU: 300 },
          reachableBooks: {
            RU: { supply: 100, imports: 50, exports: 0, blockedSupply: 0 },
          },
          lookbackTurns: 24,
        },
      ];
      expect(commodityShortagePressureForCountry(noGlobalSnapshots, "RU")).toBeGreaterThan(1.5);
    });

    it("uses globalSupply as the blockedSupplyShare denominator on partially-populated snapshots", () => {
      // Only UK is present in reachableBooks (supply 14), while world supply is 344,562.
      // A small 100-unit embargo must measure 100 / 344,562 (~0.03%), not 100 / 14 (100%).
      const partialSnapshot: CommodityPressureSnapshot[] = [
        {
          commodity: "vehicles",
          globalSupply: 344_562,
          globalDemand: 210_849,
          nationalSupply: { UK: 14 },
          nationalDemand: { UK: 1_870 },
          reachableBooks: {
            UK: {
              supply: 14,
              domesticDemand: 1_870,
              imports: 0,
              exports: 0,
              blockedSupply: 100,
            },
          },
          lookbackTurns: 24,
        },
      ];

      expect(commodityShortagePressureForCountry(partialSnapshot, "UK")).toBe(0);
    });
  });
});
