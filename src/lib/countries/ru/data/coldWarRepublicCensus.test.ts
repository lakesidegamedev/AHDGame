import { describe, expect, it } from "vitest";
import { buildColdWarRepublicCensus } from "./coldWarRepublicCensus";
import { getUaModel } from "@/lib/seeds/international/ua";
import { uaRegions1953 } from "@/lib/countries/ukr/data/uaRegions1953";

describe.each(["1953-default", "1979-default"] as const)("%s Union census", (preset) => {
  it("retains every Union republic with complete demographic distributions", () => {
    const rows = buildColdWarRepublicCensus(preset);
    expect(Object.keys(rows)).toEqual(
      preset === "1953-default"
        ? ["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"]
        : ["SU_BLR", "SU_EE", "SU_LV", "SU_LT"]
    );
    for (const row of Object.values(rows)) {
      expect(Object.keys(row)).toEqual(["ethnicity", "age", "education", "income", "urbanization"]);
      for (const buckets of Object.values(row))
        expect(Object.values(buckets).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5);
      expect(Object.keys(row.ethnicity).sort()).toEqual([
        "caucasian",
        "central_asian",
        "other",
        "russian",
        "ukrainian",
      ]);
      expect(row.ethnicity.central_asian).toBe(0);
      expect(row.ethnicity.caucasian).toBe(0);
    }
  });
});

describe("Ukrainian SSR census in the 1953 Union", () => {
  it("weights the source census by its authored regional populations", () => {
    const source = uaRegions1953;
    const census = getUaModel("1953").census;
    const population = source.reduce((sum, region) => sum + region.population, 0);
    const expected =
      source.reduce(
        (sum, region) => sum + region.population * census[region._id].ethnicity.ukrainian,
        0
      ) / population;
    expect(buildColdWarRepublicCensus("1953-default").SU_UKR.ethnicity.ukrainian).toBeCloseTo(
      expected,
      8
    );
    expect(expected).toBeGreaterThan(50);
  });
});
