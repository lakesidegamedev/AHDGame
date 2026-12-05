import { describe, expect, it } from "vitest";
import { computeCountryEconScaleMetrics, computeEconScaleByCountry } from "./econScale";

describe("computeCountryEconScaleMetrics", () => {
  it("computes modeled corporate share of half-year GDP per country and clamps to [0, 1]", () => {
    const states = [
      { _id: "TX", countryId: "US", gdp: 2_500_000 }, // $2.5T annual
      { _id: "CA", countryId: "US", gdp: 3_500_000 }, // $3.5T annual -> US total $6T annual -> $3T half-year
      { _id: "BY", countryId: "DE", gdp: 1_000_000 },
    ];
    const metrics = computeCountryEconScaleMetrics({
      states,
      corporateDailyAnchorByState: new Map([
        ["TX", 12_000_000_000],
        ["CA", 18_000_000_000], // US total $30B daily / $3T half-year = 1%
      ]),
      corporateDailyAnchorByCountry: new Map([["DE", 1e18]]), // clamps to 1
    });

    expect(metrics.get("US")?.econScale).toBeCloseTo(0.01, 6);
    expect(metrics.get("DE")?.econScale).toBe(1);

    const scaleMap = computeEconScaleByCountry({
      states,
      corporateDailyAnchorByState: new Map([
        ["TX", 12_000_000_000],
        ["CA", 18_000_000_000],
      ]),
    });
    expect(scaleMap.get("US")).toBeCloseTo(0.01, 6);
    expect(scaleMap.get("DE")).toBe(0);
  });
});
