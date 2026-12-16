import { describe, expect, it } from "vitest";
import { getUaSeedConfig } from "@/lib/countries/ukr/data/uaSeed";
import { buildColdWarRepublicMetrics } from "./coldWarRepublicMetrics";

describe.each(["1953-default", "1979-default"] as const)("%s Union republic metrics", (preset) => {
  it("weights authored indicators by source population", () => {
    const config = getUaSeedConfig(preset);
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
    expect(rows).toHaveLength(5);
    expect(rows.find((row) => row._id === "SU_UKR")?.economic.medianIncome.value).toBeCloseTo(
      expected,
      8
    );
    expect(rows.every((row) => row.countryId === "RU")).toBe(true);
  });
});
