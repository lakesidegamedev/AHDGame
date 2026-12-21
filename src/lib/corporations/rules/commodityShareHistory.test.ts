import { describe, expect, it } from "vitest";
import {
  buildSupplyingSectorTypesByCommodity,
  resolveAvailableCountryScopes,
  resolveScopedCommodityOutput,
} from "./commodityShareHistory";

describe("buildSupplyingSectorTypesByCommodity", () => {
  it("includes both base supply sectors and strategy supply overrides", () => {
    const map = buildSupplyingSectorTypesByCommodity();
    expect(map.get("iron")?.has("extraction")).toBe(true);
    expect(map.get("pharmaceuticals")?.has("healthcare")).toBe(true);
    expect(map.get("building_materials")?.has("construction")).toBe(true);
  });
});

describe("resolveAvailableCountryScopes", () => {
  it("puts home country first and deduplicates operating countries", () => {
    const scopes = resolveAvailableCountryScopes({
      homeCountryId: "US",
      sectorCountryIds: ["DE", "US", undefined],
      historyRows: [
        {
          commodityOutputByCountry: { UK: { steel: 10 } },
          sectorRevenueByTypeState: [
            { sectorType: "energy", stateId: "JP_TOK", revenueAnchor: 50 },
          ],
        },
      ],
      companyBookCountries: ["DE", "BR"],
      stateCountryMap: new Map([["JP_TOK", "JP"]]),
      knownCountryIds: new Set(["US", "DE", "UK", "JP", "BR"]),
    });

    expect(scopes).toEqual([
      { countryId: "US", isHome: true },
      { countryId: "BR", isHome: false },
      { countryId: "DE", isHome: false },
      { countryId: "JP", isHome: false },
      { countryId: "UK", isHome: false },
    ]);
  });
});

describe("resolveScopedCommodityOutput", () => {
  const stateCountryMap = new Map([
    ["US_OH", "US"],
    ["DE_BY", "DE"],
  ]);
  const extractionSet = new Set(["extraction"]);

  it("returns full output for global scope", () => {
    expect(
      resolveScopedCommodityOutput({
        commodity: "iron",
        totalOutput: 500,
        scope: "global",
        stateCountryMap,
        supplyingSectorTypes: extractionSet,
      })
    ).toEqual({ outputUnits: 500, estimated: false });
  });

  it("prefers exact company books and explicit country splits", () => {
    expect(
      resolveScopedCommodityOutput({
        commodity: "iron",
        totalOutput: 500,
        scope: "US",
        companyBookByCountry: new Map([
          ["US", 320],
          ["DE", 180],
        ]),
        stateCountryMap,
        supplyingSectorTypes: extractionSet,
      })
    ).toEqual({ outputUnits: 320, estimated: false });

    expect(
      resolveScopedCommodityOutput({
        commodity: "iron",
        totalOutput: 500,
        scope: "DE",
        explicitByCountry: { US: { iron: 300 }, DE: { iron: 200 } },
        stateCountryMap,
        supplyingSectorTypes: extractionSet,
      })
    ).toEqual({ outputUnits: 200, estimated: false });
  });

  it("stays exact when only one country had producing sectors on that turn", () => {
    expect(
      resolveScopedCommodityOutput({
        commodity: "iron",
        totalOutput: 500,
        scope: "US",
        sectorRevenueByTypeState: [
          { sectorType: "extraction", stateId: "US_OH", revenueAnchor: 1000 },
          { sectorType: "retail", stateId: "DE_BY", revenueAnchor: 2000 },
        ],
        stateCountryMap,
        supplyingSectorTypes: extractionSet,
      })
    ).toEqual({ outputUnits: 500, estimated: false });

    expect(
      resolveScopedCommodityOutput({
        commodity: "iron",
        totalOutput: 500,
        scope: "DE",
        sectorRevenueByTypeState: [
          { sectorType: "extraction", stateId: "US_OH", revenueAnchor: 1000 },
          { sectorType: "retail", stateId: "DE_BY", revenueAnchor: 2000 },
        ],
        stateCountryMap,
        supplyingSectorTypes: extractionSet,
      })
    ).toEqual({ outputUnits: 0, estimated: false });
  });

  it("splits multi-country historical turns proportionally by producing sector revenue", () => {
    expect(
      resolveScopedCommodityOutput({
        commodity: "iron",
        totalOutput: 500,
        scope: "US",
        sectorRevenueByTypeState: [
          { sectorType: "extraction", stateId: "US_OH", revenueAnchor: 3000 },
          { sectorType: "extraction", stateId: "DE_BY", revenueAnchor: 1000 },
        ],
        stateCountryMap,
        supplyingSectorTypes: extractionSet,
      })
    ).toEqual({ outputUnits: 375, estimated: true });
  });
});
