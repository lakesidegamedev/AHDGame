import { describe, expect, it } from "vitest";
import { getUaSeedConfig } from "@/lib/countries/ukr/data/uaSeed";
import { getBlrSeedConfig } from "@/lib/countries/blr/data/blrSeed";
import { buildColdWarRepublicMetrics } from "./coldWarRepublicMetrics";

describe.each([
  ["1953-default", getUaSeedConfig, "SU_UKR", 5],
  ["1979-default", getBlrSeedConfig, "SU_BLR", 4],
] as const)("%s Union republic metrics", (preset, getSeedConfig, republicId, count) => {
  it("weights authored indicators by source population", () => {
    const config = getSeedConfig(preset);
    const population = config.regions.reduce((sum, row) => sum + row.population, 0);
    const expected =
      config.regions.reduce(
        (sum, row) =>
          sum +
          row.population *
            config.metrics.find((metric) => metric._id === row._id)!.economic.medianIncome.value,
        0
      ) / population;
    const rows = buildColdWarRepublicMetrics(preset);
    expect(rows).toHaveLength(count);
    expect(rows.find((row) => row._id === republicId)?.economic.medianIncome.value).toBeCloseTo(
      expected,
      8
    );
    expect(rows.every((row) => row.countryId === "RU")).toBe(true);
  });
});
