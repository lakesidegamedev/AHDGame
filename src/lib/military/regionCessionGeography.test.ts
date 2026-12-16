import { describe, expect, it } from "vitest";
import { CA_REGION_CODES } from "@/lib/countries/ca/data/canadaGeometry";
import { US_REGION_CODES } from "@/lib/maps/usaGeometry";
import { regionCessionBorders } from "./regionCessionGeography";
import { validateRegionCessionGeography } from "./rules/regionCession";

describe("region cession land borders", () => {
  it("includes the full playable US–Canada land frontier in both directions", async () => {
    const borders = await regionCessionBorders([...US_REGION_CODES, ...CA_REGION_CODES]);
    const canada = new Set<string>(CA_REGION_CODES);
    const international = Object.fromEntries(
      US_REGION_CODES.flatMap((id) => {
        const neighbors = [...(borders.get(id) ?? [])].filter((other) => canada.has(other));
        for (const neighbor of neighbors) expect(borders.get(neighbor)).toContain(id);
        return neighbors.length ? [[id, neighbors.sort()]] : [];
      })
    );
    expect(international).toEqual({
      AK: ["CA_BC", "CA_YT"],
      ID: ["CA_BC"],
      ME: ["CA_NB", "CA_QC"],
      MI: ["CA_ON"],
      MN: ["CA_MB", "CA_ON"],
      MT: ["CA_AB", "CA_BC", "CA_SK"],
      ND: ["CA_MB", "CA_SK"],
      NH: ["CA_QC"],
      NY: ["CA_ON", "CA_QC"],
      VT: ["CA_QC"],
      WA: ["CA_BC"],
    });
    expect(borders.get("AZ")).not.toContain("CO");
    expect(borders.get("CA_NS")).not.toContain("CA_PE");
  });

  it("keeps links when the game uses a republic or an independent sub-region ID", async () => {
    const borders = await regionCessionBorders([
      "SCO_STH",
      "SCO_LOT",
      "NEE",
      "NEW",
      "WMI",
      "NIR",
      "DON",
      "PL_MAL",
      "SU_UKR",
      "RO_MOL",
      "NH",
      "QC_EST",
      "AB_SOU",
      "MT",
    ]);
    expect(borders.get("SCO_STH")).toContain("NEE");
    expect(borders.get("SCO_STH")).not.toContain("NIR");
    expect(borders.get("NEW")).toContain("WMI");
    expect(borders.get("NIR")).toContain("DON");
    expect(borders.get("SU_UKR")).toEqual(new Set(["PL_MAL", "RO_MOL"]));
    expect(borders.get("QC_EST")).toContain("NH");
    expect(borders.get("AB_SOU")).toContain("MT");
  });

  it("uses current ownership for the next cession on the same border", async () => {
    const regions = [
      { id: "DC", countryId: "US" as const },
      { id: "WA", countryId: "US" as const },
      { id: "OR", countryId: "US" as const },
      { id: "CA_BC", countryId: "CA" as const },
      { id: "CA_ON", countryId: "CA" as const },
    ];
    const borders = await regionCessionBorders(regions.map((region) => region.id));
    const options = { cedingCountry: "US", receivingCountry: "CA" } as const;
    function check(regionId: string, ownership: typeof regions) {
      return validateRegionCessionGeography(
        { regionId, ...options },
        {
          regions: ownership,
          borderingRegionIds: [...(borders.get(regionId) ?? [])],
          capitalRegionId: "DC",
        }
      );
    }
    expect(check("WA", regions)).toEqual({ ok: true });
    expect(check("OR", regions).ok).toBe(false);
    const after = regions.map((row) =>
      row.id === "WA" ? { ...row, countryId: "CA" as const } : row
    );
    expect(check("OR", after)).toEqual({ ok: true });
    expect(check("WA", after).ok).toBe(false);
  });
});
