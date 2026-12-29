import { describe, expect, it } from "vitest";
import { uaRegions1953 } from "@/lib/countries/ukr/data/uaRegions1953";
import { uaRegions } from "@/lib/countries/ukr/data/uaRegions";
import { blrRegions1953 } from "@/lib/countries/blr/data/blrRegions1953";
import { blrRegions } from "@/lib/countries/blr/data/blrRegions";
import { balRegions1953 } from "@/lib/countries/bal/data/balRegions1953";
import { balRegions } from "@/lib/countries/bal/data/balRegions";
import { getStateResourceCapacity } from "@/lib/seeds/reference/stateResourceCapacity";
import { aggregateColdWarRepublics } from "./coldWarRepublicAggregation";
import { buildColdWarRepublicPreset } from "./coldWarRepublicPresets";
import { ruRegions1953 } from "./ruRegions1953";
import { ruRegions } from "./ruRegions";
import { RU_NATIONALITIES_SEATS } from "./ruSeats";
import { nationalitiesSeatsForRegions } from "./ruSeats";

/** Ukraine is a country of its own in 1979; the other republics stay in the Union. */
const REPUBLIC_IDS = {
  "1953-default": ["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"],
  "1979-default": ["SU_BLR", "SU_EE", "SU_LV", "SU_LT"],
};

describe.each([
  {
    preset: "1953-default",
    members: "all",
    regions: [...uaRegions1953, ...blrRegions1953, ...balRegions1953],
  },
  {
    preset: "1979-default",
    members: "withoutUkraine",
    regions: [...uaRegions, ...blrRegions, ...balRegions],
  },
])("Cold War republic aggregation: $preset", ({ preset, members, regions }) => {
  const capacity = getStateResourceCapacity(preset);
  const result = buildColdWarRepublicPreset(preset as "1953-default" | "1979-default");

  it("preserves source population, GDP, and source chamber seats exactly", () => {
    expect(result.map((row) => row.id)).toEqual(REPUBLIC_IDS[preset as keyof typeof REPUBLIC_IDS]);
    const inUnion = regions.filter((row) => members === "all" || row.countryId !== "UKR");
    for (const field of ["population", "gdp", "sourceHouseDistricts"] as const) {
      const sourceField = field === "sourceHouseDistricts" ? "houseDistricts" : field;
      expect(result.reduce((sum, row) => sum + row[field], 0)).toBeCloseTo(
        inUnion.reduce((sum, row) => sum + row[sourceField], 0),
        8
      );
    }
  });

  it("preserves every resource under its original owner without legacy RU duplicates", () => {
    for (const aggregate of result) {
      const expected: Record<string, number> = {};
      for (const id of aggregate.sourceRegionIds) {
        for (const [resource, value] of Object.entries(
          capacity[`${aggregate.sourceCountryId}:${id}`]?.resources ?? {}
        )) {
          expected[resource] = (expected[resource] ?? 0) + value;
        }
      }
      expect(aggregate.resources).toEqual(expected);
    }
    expect(result.find((row) => row.id === "SU_EE")?.resources.oil).toBeGreaterThan(0);
  });

  it("rejects incomplete, repeated, wrongly owned, and unaccounted source regions", () => {
    expect(() => aggregateColdWarRepublics(regions.slice(1), capacity)).toThrow(/Missing/);
    expect(() => aggregateColdWarRepublics([...regions, regions[0]], capacity)).toThrow(
      /Duplicate/
    );
    expect(() =>
      aggregateColdWarRepublics([{ ...regions[0], countryId: "RU" }, ...regions.slice(1)], capacity)
    ).toThrow(/wrongly owned/);
    expect(() =>
      aggregateColdWarRepublics([...regions, { ...regions[0], _id: "EXTRA" }], capacity)
    ).toThrow(/Unmapped/);
  });
});

describe("authored republic totals", () => {
  it.each([
    [
      "1953-default",
      [
        [41_000_000, 291_667, 435],
        [7_700_000, 50_000, 360],
        [650_000, 7_000, 67],
        [1_000_000, 11_500, 104],
        [1_250_000, 10_667, 129],
      ],
    ],
    [
      "1979-default",
      [
        [9_500_000, 450_000, 360],
        [1_500_000, 93_000, 61],
        [2_500_000, 150_000, 101],
        [3_400_000, 177_000, 138],
      ],
    ],
  ] as const)("keeps %s population, GDP, and source chamber seats", (preset, expected) => {
    expect(
      buildColdWarRepublicPreset(preset).map(({ population, gdp, sourceHouseDistricts }) => [
        population,
        gdp,
        sourceHouseDistricts,
      ])
    ).toEqual(expected);
  });
});

describe("Cold War representation inputs", () => {
  it.each([
    ["1953-default", 182, [435, 360, 67, 104, 129]],
    ["1979-default", 48, [360, 61, 101, 138]],
  ] as const)(
    "%s separates Union and republic seats",
    async (preset, expectedUnion, expectedRepublic) => {
      const { buildColdWarRepublicRepresentation } = await import("./coldWarRepublicPresets");
      const representation = buildColdWarRepublicRepresentation(preset);
      expect(representation.reduce((sum, row) => sum + row.unionSeats, 0)).toBe(expectedUnion);
      expect(representation.map((row) => row.republicSeats)).toEqual(expectedRepublic);
      expect(representation.map((row) => row.nationalitiesSeats)).toEqual(
        REPUBLIC_IDS[preset].map(() => 25)
      );
      expect(representation.every((row) => row.unionSeats > 0)).toBe(true);
    }
  );
});

it("restores the existing Union and Nationalities chamber baselines", async () => {
  const { buildColdWarRepublicRepresentation } = await import("./coldWarRepublicPresets");
  for (const [preset, regions, total, nationalities] of [
    ["1953-default", ruRegions1953, 708, 640],
    ["1979-default", ruRegions, 607, 615],
  ] as const) {
    const republics = buildColdWarRepublicRepresentation(preset);
    expect(
      regions.reduce((sum, row) => sum + row.houseDistricts, 0) +
        republics.reduce((sum, row) => sum + row.unionSeats, 0)
    ).toBe(total);
    expect(
      Object.values(RU_NATIONALITIES_SEATS).reduce((sum, seats) => sum + seats, 0) +
        republics.reduce((sum, row) => sum + row.nationalitiesSeats, 0)
    ).toBe(nationalities);
  }
});

it("uses the existing 1991 succession region identities", async () => {
  const { sovietUnionRegions1991 } = await import("./sovietUnionRegions1991");
  const ids = new Set(sovietUnionRegions1991.map((region) => region._id));
  for (const republic of buildColdWarRepublicPreset("1979-default")) {
    expect(ids.has(republic.id)).toBe(true);
  }
});

it("adds Nationalities seats only for present Cold War republics", () => {
  const ids = buildColdWarRepublicPreset("1953-default").map((row) => row.id);
  for (const preset of ["1953-default", "1979-default"]) {
    const seats = nationalitiesSeatsForRegions(ids, preset);
    expect(ids.map((id) => seats[id])).toEqual([25, 25, 25, 25, 25]);
    expect(Object.values(seats).reduce((a, b) => a + b, 0)).toBe(640);
    expect(nationalitiesSeatsForRegions([], preset)).toEqual(RU_NATIONALITIES_SEATS);
  }
  expect(nationalitiesSeatsForRegions(ids, "1991-default")).toEqual(RU_NATIONALITIES_SEATS);
});
