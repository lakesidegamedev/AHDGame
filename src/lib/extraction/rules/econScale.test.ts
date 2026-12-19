import { describe, expect, it } from "vitest";
import {
  computeCountryEconScaleMetrics,
  computeEconScaleByCountry,
  computeStateEconScaleMetrics,
} from "./econScale";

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

describe("computeStateEconScaleMetrics", () => {
  it("isolates per-state modeled share so industrial states do not distort non-industrial peers", () => {
    const states = [
      { _id: "CA", countryId: "US", gdp: 10_000_000 }, // $10T annual -> $5T half-year
      { _id: "NC", countryId: "US", gdp: 1_500_000 }, // $1.5T annual -> $750B half-year
      { _id: "MS", countryId: "US", gdp: 500_000 }, // $500B annual -> $250B half-year
    ];
    const byState = computeStateEconScaleMetrics({
      states,
      corporateDailyAnchorByState: new Map([
        ["CA", 1_500_000_000_000], // 30% of CA half-year GDP
        ["NC", 3_000_000_000], // 0.4% of NC half-year GDP
        ["MS", 300_000_000_000], // >100% -> clamped to 1.0
      ]),
    });

    expect(byState.get("CA")?.econScale).toBeCloseTo(0.3, 6);
    expect(byState.get("NC")?.econScale).toBeCloseTo(0.004, 6);
    expect(byState.get("MS")?.econScale).toBe(1);
    expect(byState.get("NC")?.halfYearGdpAnchor).toBeCloseTo(750_000_000_000, 0);
  });
});
