import { describe, expect, it } from "vitest";
import { SEAT_GROUPS_2027 } from "@/lib/constants/historicalSeatsTables";
import type { CountryId } from "@/lib/constants/countries";
import { INDEPENDENT_SLUGS, SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { REGION_TABLES } from "@/lib/seeds/contract/regionTables";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { build2027RegistrationSeeds } from "@/lib/seeds/registration/registrationLanes2027";
import { validateSeed } from "@/lib/seeds/registration/registrationLanes";

const totals = (countryId: CountryId, office: string, key: "state" | "party") => {
  const sums: Record<string, number> = {};
  for (const seat of SEAT_GROUPS_2027[countryId] ?? [])
    if (seat.officeType === office)
      sums[seat[key]] = (sums[seat[key]] ?? 0) + (seat.seatsHeld ?? 1);
  return sums;
};
const regional = (countryId: CountryId, field: "houseDistricts" | "stateSenateSeats") =>
  Object.fromEntries(
    REGION_TABLES[countryId]!.table["2027-default"]!.map((region) => [region._id, region[field]])
  );

describe("2027 parliaments of Austria, Spain, Finland, Greece and Ireland", () => {
  it.each([
    ["AT", "deputy", "houseDistricts"],
    ["ES", "deputy", "houseDistricts"],
    ["ES", "senator", "stateSenateSeats"],
    ["FI", "deputy", "houseDistricts"],
    ["GR", "deputy", "houseDistricts"],
    ["IE", "dail", "houseDistricts"],
  ] as const)("%s %s fills every region", (countryId, office, field) => {
    expect(totals(countryId, office, "state")).toEqual(regional(countryId, field));
  });

  it("follows the latest national results", () => {
    expect(totals("AT", "deputy", "party")).toEqual({
      at_fpo: 57,
      at_ovp: 51,
      at_spo: 41,
      at_neos: 18,
      at_grune: 16,
    });
    expect(totals("ES", "deputy", "party")).toMatchObject({ es_pp: 137, es_psoe: 121, es_vox: 33 });
    expect(totals("FI", "deputy", "party")).toMatchObject({ fi_kok: 48, fi_ps: 46, fi_sdp: 43 });
    expect(totals("GR", "deputy", "party")).toMatchObject({ gr_nd: 158, gr_syriza: 48 });
    expect(totals("IE", "dail", "party")).toMatchObject({ ie_ff: 44, ie_sf: 36, ie_fg: 35 });
    expect(Object.values(totals("IE", "seanad", "party")).reduce((a, b) => a + b, 0)).toBe(60);
    expect(totals("IE", "uachtaran", "party")).toEqual({ ie_ind: 1 });
  });

  it("names only parties that open in the world", () => {
    for (const countryId of ["AT", "ES", "FI", "GR", "IE"] as const) {
      const names = new Set(partySeedsForPreset(countryId, "2027-default").map((p) => p.name));
      for (const seat of SEAT_GROUPS_2027[countryId] ?? [])
        if (!INDEPENDENT_SLUGS.has(seat.party)) expect(names).toContain(SLUG_TO_NAME[seat.party]);
    }
  });
});

describe("2027 opening party strength", () => {
  const rows = build2027RegistrationSeeds();
  const strengths = (countryId: string) => {
    const sums = new Map<string, number>();
    for (const row of rows.filter((entry) => entry.countryId === countryId))
      for (const party of row.parties)
        sums.set(party.abbr, (sums.get(party.abbr) ?? 0) + party.org);
    return sums;
  };

  it("adds up in every region and is never an equal split", () => {
    for (const row of rows) expect(validateSeed(row, 0.01)).toBeNull();
    for (const countryId of new Set(rows.map((row) => row.countryId))) {
      const values = [...strengths(countryId).values()];
      expect(Math.max(...values) - Math.min(...values), countryId).toBeGreaterThan(1);
    }
  });

  it("puts the largest party of each parliament first", () => {
    for (const [countryId, largest] of [
      ["AT", "FPÖ"],
      ["ES", "PP"],
      ["GR", "ND"],
      ["HU", "TISZA"],
      ["RU", "ER"],
      ["AR", "LLA"],
    ] as const) {
      const ranked = [...strengths(countryId)].sort((a, b) => b[1] - a[1]);
      expect(ranked[0]?.[0], countryId).toBe(largest);
    }
  });
});
