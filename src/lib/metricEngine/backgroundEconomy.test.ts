import { describe, expect, it } from "vitest";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { backgroundSectorMass } from "./backgroundEconomy";

const state = { _id: "CA", countryId: "US", gdp: 1_000_000 };

describe("backgroundSectorMass", () => {
  it("returns one positive revenue term per operating lane", () => {
    const mass = backgroundSectorMass(state, "1991-default");
    expect(mass.map((row) => row.sectorType)).toEqual([...OPERATING_SECTOR_TYPES]);
    expect(mass.every((row) => row.revenue > 0)).toBe(true);
  });

  it("is a pure function of the region doc and preset", () => {
    expect(backgroundSectorMass(state, "1991-default")).toEqual(
      backgroundSectorMass({ ...state }, "1991-default")
    );
  });

  it("scales with regional GDP", () => {
    const small = backgroundSectorMass({ ...state, gdp: 1_000_000 }, "1991-default");
    const large = backgroundSectorMass({ ...state, gdp: 4_000_000 }, "1991-default");
    const sum = (rows: { revenue: number }[]) =>
      rows.reduce((total, row) => total + row.revenue, 0);
    expect(sum(large)).toBeGreaterThan(sum(small));
  });

  it("treats a missing GDP as no background economy beyond the era floor", () => {
    const mass = backgroundSectorMass({ ...state, gdp: Number.NaN }, "1991-default");
    expect(mass.every((row) => Number.isFinite(row.revenue))).toBe(true);
  });

  it("scales residual background mass to half-year regional GDP minus owned revenue", () => {
    const sum = (rows: { revenue: number }[]) =>
      rows.reduce((total, row) => total + row.revenue, 0);
    // $2T annual US state -> $1T half-year daily GDP in anchor dollars.
    const full = backgroundSectorMass(
      { _id: "GA", countryId: "US", gdp: 2_000_000 },
      "2019-default"
    );
    expect(sum(full)).toBeGreaterThan(999_000_000_000);
    expect(sum(full)).toBeLessThan(1_001_000_000_000);

    // $1B corporate slice leaves ~$999B unmodeled background (~0.1% corporate share).
    const smallOwned = backgroundSectorMass(
      { _id: "GA", countryId: "US", gdp: 2_000_000 },
      "2019-default",
      1_000_000_000
    );
    expect(sum(smallOwned)).toBeGreaterThan(998_000_000_000);
    expect(sum(smallOwned)).toBeLessThan(1_000_000_000_000);

    // Fully industrialized region whose owned output exceeds half-year GDP leaves 0 background.
    const fullyModeled = backgroundSectorMass(
      { _id: "MS", countryId: "US", gdp: 500_000 },
      "2019-default",
      300_000_000_000
    );
    expect(sum(fullyModeled)).toBe(0);
  });
});
