import { describe, expect, it } from "vitest";
import { rpRegionsForCountry } from "@/lib/world/rp/rpModeManifest";
import { buildSeedExpectations, condensedExpectations, regionsExpectedIn } from "./expectations";

describe("condensed 2027 expectations", () => {
  const full = buildSeedExpectations("2027-default");
  const condensed = condensedExpectations(full);

  it("expects the condensed region count, and the full one on the full map", () => {
    expect(regionsExpectedIn(condensed, "US")).toBe(rpRegionsForCountry("US").length);
    expect(regionsExpectedIn(full, "US")).toBe(51);
  });

  it("does not expect regions in countries the layout runs in the background", () => {
    expect(full.seededCountryIds).toContain("CA");
    expect(condensed.seededCountryIds).not.toContain("CA");
    for (const id of condensed.seededCountryIds)
      expect(regionsExpectedIn(condensed, id), id).toBeGreaterThan(0);
  });
});
