import { describe, expect, it } from "vitest";
import { buildColdWarRepublicCensus } from "./coldWarRepublicCensus";
import { getUaModel } from "@/lib/seeds/international/ua";
import { uaRegions1953 } from "@/lib/countries/ukr/data/uaRegions1953";
import { uaRegions } from "@/lib/countries/ukr/data/uaRegions";

describe.each(["1953-default", "1979-default"] as const)("%s Union census", (preset) => {
  it("retains five distinct republics with complete demographic distributions", () => {
    const rows = buildColdWarRepublicCensus(preset);
    expect(Object.keys(rows)).toEqual(["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"]);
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
    expect(rows.SU_UKR.ethnicity.ukrainian).toBeGreaterThan(50);
  });
  it("weights the Ukrainian source census by its authored regional populations", () => {
    const era = preset === "1953-default" ? "1953" : "1979";
    const source = era === "1953" ? uaRegions1953 : uaRegions;
    const census = getUaModel(era).census;
    const population = source.reduce((sum, region) => sum + region.population, 0);
    const expected =
      source.reduce(
        (sum, region) => sum + region.population * census[region._id].ethnicity.ukrainian,
        0
      ) / population;
    expect(buildColdWarRepublicCensus(preset).SU_UKR.ethnicity.ukrainian).toBeCloseTo(expected, 8);
  });
});
