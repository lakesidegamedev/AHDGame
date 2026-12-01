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

describe.each([
  { preset: "1953-default", regions: [...uaRegions1953, ...blrRegions1953, ...balRegions1953] },
  { preset: "1979-default", regions: [...uaRegions, ...blrRegions, ...balRegions] },
])("Cold War republic aggregation: $preset", ({ preset, regions }) => {
  const capacity = getStateResourceCapacity(preset);
  const result = buildColdWarRepublicPreset(preset as "1953-default" | "1979-default");

  it("preserves source population, GDP, and source chamber seats exactly", () => {
    expect(result.map((row) => row.id)).toEqual(["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"]);
    for (const field of ["population", "gdp", "sourceHouseDistricts"] as const) {
      const sourceField = field === "sourceHouseDistricts" ? "houseDistricts" : field;
      expect(result.reduce((sum, row) => sum + row[field], 0)).toBeCloseTo(
        regions.reduce((sum, row) => sum + row[sourceField], 0),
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
        [49_800_000, 875_000, 435],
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
