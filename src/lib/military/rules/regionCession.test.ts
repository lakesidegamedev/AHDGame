import { describe, expect, it } from "vitest";
import { validateRegionCessionGeography, type RegionCessionGeography } from "./regionCession";

const terms = { regionId: "NIR", cedingCountry: "UK", receivingCountry: "IE" } as const;
const regions = [
  { id: "NIR", countryId: "UK" },
  { id: "LON", countryId: "UK" },
  { id: "DON", countryId: "IE" },
  { id: "COR", countryId: "IE" },
] as const;
const geography: RegionCessionGeography = {
  regions,
  borderingRegionIds: ["DON"],
  capitalRegionId: "LON",
};

describe("region cession eligibility", () => {
  it("uses current ownership of both sides of the border", () => {
    expect(validateRegionCessionGeography(terms, geography)).toEqual({ ok: true });
    const conqueredBorder = regions.map((region) =>
      region.id === "DON" ? { ...region, countryId: "UK" as const } : region
    );
    expect(
      validateRegionCessionGeography(terms, { ...geography, regions: conqueredBorder })
    ).toEqual({
      ok: false,
      error: "The region must share a land border with territory the receiving country owns.",
    });
  });

  it("refuses a stale offer for territory the ceding country has lost", () => {
    const changed = regions.map((region) =>
      region.id === "NIR" ? { ...region, countryId: "FR" as const } : region
    );
    expect(validateRegionCessionGeography(terms, { ...geography, regions: changed })).toMatchObject(
      { ok: false }
    );
  });

  it("protects capitals and the last region", () => {
    expect(validateRegionCessionGeography({ ...terms, regionId: "LON" }, geography)).toEqual({
      ok: false,
      error: "A country cannot cede its capital region.",
    });
    expect(
      validateRegionCessionGeography(terms, {
        ...geography,
        regions: regions.filter((region) => region.id !== "LON"),
      })
    ).toEqual({ ok: false, error: "A country cannot cede its last region." });
  });

  it("requires a verified capital even when other eligibility checks pass", () => {
    expect(
      validateRegionCessionGeography(terms, { ...geography, capitalRegionId: null })
    ).toMatchObject({ ok: false });
  });
});
