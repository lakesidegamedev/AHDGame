import { describe, expect, it } from "vitest";
import {
  chooseSeedExtractionSite,
  rankDistinctExtractionStrategiesInState,
  rankSeedExtractionSites,
} from "./seedPlacement";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { getStateResourceCapacity } from "@/lib/seeds/reference/stateResourceCapacity";

describe("fresh miners use viable deposits", () => {
  it.each(["US", "UK", "JP"])(
    "finds abundant real deposits in %s rather than using the capital",
    (country) => {
      const regions = Object.entries(getStateResourceCapacity("1991-default"))
        .filter(([, row]) => row.countryId === country)
        .map(([key, row]) => ({ stateId: key.split(":")[1]!, resources: row.resources }));
      const site = chooseSeedExtractionSite(regions);
      expect(site).not.toBeNull();
      expect(site!.supportedDailyRevenue).toBeGreaterThan(25_000 * 100);
      expect(site!.stateId).not.toBe(country === "JP" ? "TOK" : country === "UK" ? "LON" : "DC");
    }
  );
  it("rejects barren geography instead of granting imaginary production", () => {
    expect(chooseSeedExtractionSite([{ stateId: "TOK", resources: {} }])).toBeNull();
  });
  it("ranks only supported deposits descending by revenue", () => {
    const ranked = rankSeedExtractionSites([
      { stateId: "BARREN", resources: {} },
      { stateId: "SMALL", resources: { coal: 100 } },
      { stateId: "LARGE", resources: { coal: 10_000 } },
    ]);
    expect(ranked.map((r) => r.stateId)).toEqual(["LARGE", "SMALL"]);
    expect(ranked[0]!.supportedDailyRevenue).toBeGreaterThan(ranked[1]!.supportedDailyRevenue);
  });

  it("returns valid extraction strategy IDs (never raw resource names) for single-region diversification", () => {
    const validIds = new Set(SECTOR_STRATEGIES.extraction.map((s) => s.id));
    const strategies = rankDistinctExtractionStrategiesInState({
      oil: 100_000,
      natural_gas: 50_000,
      coal: 20_000,
      iron: 0,
    });
    expect(strategies.length).toBeGreaterThanOrEqual(2);
    for (const id of strategies) {
      expect(validIds.has(id), `${id} should be a valid extraction strategy`).toBe(true);
    }
    expect(strategies).not.toContain("standard");
    expect(strategies).not.toContain("oil");
    expect(strategies).not.toContain("coal");
    expect(strategies).not.toContain("natural_gas");
    expect(strategies).not.toContain("iron");
    expect(rankDistinctExtractionStrategiesInState(undefined)).toEqual([]);
  });
});
