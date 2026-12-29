import { describe, expect, it } from "vitest";

import { getCabinetCountryIds } from "@/lib/constants/cabinetPositions";
import { INITIAL_RATES_2027 } from "@/lib/constants/currenciesTables";
import type { CountryId } from "@/lib/constants/countriesCore";
import { toUsd, UNCONVERTED_COUNTRIES } from "./fxNormalize";

describe("toUsd", () => {
  it("divides by the country's base rate", () => {
    // Rates are local currency per 1 USD, so a local value divides by the rate.
    expect(toUsd(106, "JP")).toBeCloseTo(1);
    expect(toUsd(75, "UK")).toBeCloseTo(100);
    expect(toUsd(92, "DE")).toBeCloseTo(100);
  });

  it("returns the value unchanged for an unknown country", () => {
    expect(toUsd(1234, "ZZ")).toBe(1234);
    expect(toUsd(1234, "")).toBe(1234);
  });

  it("short-circuits a rate of exactly 1", () => {
    expect(toUsd(1234, "US")).toBe(1234);
    expect(toUsd(1234, "RTX")).toBe(1234);
  });

  it("matches the modern starting rate of every country", () => {
    // The euro six keep legacy rows in the table that only convert older budgets.
    // Older entries here are rounder than the table, hence the tolerance.
    const euro = new Set(["FR", "IT", "ES", "GR", "AT", "FI"]);
    for (const id of getCabinetCountryIds()) {
      if (UNCONVERTED_COUNTRIES.has(id)) continue;
      const rate = euro.has(id) ? 0.92 : INITIAL_RATES_2027[id as CountryId];
      expect(rate, id).toBeDefined();
      const ratio = (toUsd(1000, id) * rate!) / 1000;
      expect(ratio, id).toBeGreaterThan(0.9);
      expect(ratio, id).toBeLessThan(1.5);
    }
  });

  it("leaves currencies that changed since alone in older worlds", () => {
    expect(toUsd(13_800, "RU", 1953)).toBe(13_800);
    expect(toUsd(106, "JP", 1953)).toBeCloseTo(1);
    expect(toUsd(92.5, "RU", 2027)).toBeCloseTo(1);
  });

  it("passes zero and negative values through the same conversion", () => {
    expect(toUsd(0, "JP")).toBe(0);
    expect(toUsd(-212, "JP")).toBeCloseTo(-2);
  });
});
