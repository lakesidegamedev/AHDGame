import { describe, expect, it } from "vitest";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { computeBuildCost } from "./capacityEconomy";
import {
  buildCapexBomPreview,
  CAPEX_BOM_COMMODITIES,
  resolveCapexLivePriceMap,
  sectorCapexBasket,
} from "./capexBom";

describe("sector capital-goods BOMs", () => {
  it("covers every operating sector type with compact weights summing to 1 and zero raw iron", () => {
    for (const sectorType of OPERATING_SECTOR_TYPES) {
      const entries = buildCapexBomPreview({ sectorType, materialBudgetAnchor: 1000 });
      expect(entries.length, `${sectorType} BOM size`).toBeGreaterThanOrEqual(5);
      expect(entries.length, `${sectorType} BOM size`).toBeLessThanOrEqual(8);
      const sum = entries.reduce((acc, entry) => acc + entry.weight, 0);
      expect(sum, `${sectorType} weight sum`).toBeCloseTo(1, 10);
      expect(
        entries.some((e) => e.commodity === "iron"),
        `${sectorType} raw iron`
      ).toBe(false);
      expect(
        entries.some((e) => e.commodity === "vehicles" && e.weight >= 0.06),
        `${sectorType} includes vehicles`
      ).toBe(true);
      expect(
        entries.some((e) => e.tier === "core"),
        `${sectorType} has core tier`
      ).toBe(true);
      const basket = sectorCapexBasket(sectorType);
      expect(basket, `${sectorType} basket`).not.toBeNull();
    }
    expect(CAPEX_BOM_COMMODITIES.length).toBeGreaterThanOrEqual(8);
  });

  it("keeps construction sectors free of construction_services self-dependency so short countries can bootstrap", () => {
    const constructionBasket = sectorCapexBasket("construction")!;
    expect(constructionBasket.construction_services ?? 0).toBe(0);
    expect(constructionBasket.vehicles).toBeGreaterThan(0.3);
    expect(constructionBasket.steel).toBeGreaterThan(0.2);
    expect(constructionBasket.building_materials).toBeGreaterThan(0.2);
  });

  it("differentiates asset-light, high-tech, property, and heavy industrial sectors", () => {
    const fin = sectorCapexBasket("financial")!;
    const realEstate = sectorCapexBasket("real_estate")!;
    const logistics = sectorCapexBasket("logistics")!;
    const tech = sectorCapexBasket("technology")!;

    expect(fin.software!).toBeGreaterThan(realEstate.software ?? 0);
    expect(realEstate.construction_services!).toBeGreaterThan(fin.construction_services!);
    expect(realEstate.timber!).toBeGreaterThan(0.05);
    expect(realEstate.timber!).toBeLessThanOrEqual(0.08);
    expect(logistics.vehicles!).toBeGreaterThanOrEqual(0.4);
    expect(tech.electronics!).toBeGreaterThan(0.3);
  });
});

describe("build preview prices", () => {
  it("uses national prices for domestic services and global prices for tradable goods", () => {
    const prices = resolveCapexLivePriceMap(
      [
        {
          commodity: "construction_services",
          basePrice: 3500,
          globalPrice: 28000,
          nationalPrices: { US: 14000, CN: 29400 },
        },
        {
          commodity: "steel",
          basePrice: 800,
          globalPrice: 2400,
          nationalPrices: { US: 9999 },
        },
      ],
      "US",
      1
    );
    expect(prices.construction_services).toBe(14000);
    expect(prices.steel).toBe(2400);
  });
});

describe("build cost fee separation and BOM reconciliation", () => {
  it("reconciles materialCostAnchor + nonMaterialFeesAnchor === totalAnchor and isolates dominance tolls", () => {
    const baseInput = {
      sectorType: "chemical_industries" as const,
      units: 600,
      strategyId: "standard",
      year: 2039,
      preset: "2027-default",
      eraUnitScale: 1,
      primeRate: 5,
      acumen: 50,
      hostCostOfLivingIndex: 120,
    };
    const competitive = computeBuildCost({ ...baseInput, marketSharePercent: 10 });
    const dominant = computeBuildCost({
      ...baseInput,
      marketSharePercent: 85,
      commodityDominanceRatio: 3,
    });

    expect(competitive.materialCostAnchor + competitive.nonMaterialFeesAnchor).toBeCloseTo(
      competitive.totalAnchor,
      6
    );
    expect(dominant.materialCostAnchor + dominant.nonMaterialFeesAnchor).toBeCloseTo(
      dominant.totalAnchor,
      6
    );
    // Dominance raises totalAnchor via nonMaterialFeesAnchor, never physical materialCostAnchor.
    expect(dominant.totalAnchor).toBeGreaterThan(competitive.totalAnchor);
    expect(dominant.materialCostAnchor).toBeCloseTo(competitive.materialCostAnchor, 6);
    expect(dominant.nonMaterialFeesAnchor).toBeGreaterThan(competitive.nonMaterialFeesAnchor);

    // BOM preview rows reconcile exactly to materialCostAnchor.
    const rows = buildCapexBomPreview({
      sectorType: "chemical_industries",
      materialBudgetAnchor: dominant.materialCostAnchor,
      eraUnitScale: 1,
    });
    const rowSum = rows.reduce((acc, row) => acc + row.spendAnchor, 0);
    expect(rowSum).toBeCloseTo(dominant.materialCostAnchor, 6);
  });
});
