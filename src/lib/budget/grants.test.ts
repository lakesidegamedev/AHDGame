import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { processFormulaGrants } from "./grants";
import {
  allocateFormulaGrants,
  formulaGrantPool,
  annualFormulaGrantPool,
  programCostsNetOfGrants,
  grantPovertyRate,
  openingRegionalGrantBudget,
} from "./rules/formulaGrants";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";

describe("formula grant allocation", () => {
  it("takes the pool out of the categories it pays for without bleeding Defense or Social Security", () => {
    const before = {
      healthcare: 2000,
      infrastructure: 100,
      education: 500,
      incomeSecurity: 600,
      defense: 900,
      socialSecurity: 1500,
      other: 1900,
    };
    const net = programCostsNetOfGrants(before, 1270, formulaGrants);
    const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    expect(total(before) - total(net)).toBeCloseTo(1270, 6);
    // Highways ask for more than infrastructure holds; national programs keep a fifth.
    expect(net.infrastructure).toBeCloseTo(20, 6);
    // Overflow spills to other grant-bearing categories, never Defense or Social Security.
    expect(net.defense).toBe(900);
    expect(net.socialSecurity).toBe(1500);
    expect(net.healthcare).toBeLessThan(2000 - (1270 * 11.5) / 18.5);
    expect(programCostsNetOfGrants(before, 0, formulaGrants)).toEqual(before);
  });
  it("retains the annual appropriation through intra-year revenue changes, including a zero pool", () => {
    for (const revenue of [0, 1000, 10000]) {
      expect(annualFormulaGrantPool(185, revenue, formulaGrants)).toBe(185);
      expect(annualFormulaGrantPool(0, revenue, formulaGrants)).toBe(0);
    }
    expect(annualFormulaGrantPool(undefined, 1000, formulaGrants)).toBe(185);
    expect(formulaGrantPool(2000, formulaGrants)).toBe(370);
  });
  it("loads _id-keyed poverty records with country isolation and valid zero rates", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await db.collection("states").insertMany([
      { _id: "A" as never, countryId: "US", population: 100 },
      { _id: "B" as never, countryId: "US", population: 100 },
      { _id: "C" as never, countryId: "UK", population: 100 },
    ]);
    await db.collection("macroMetrics").insertMany([
      { _id: "A" as never, countryId: "US", economic: { povertyRate: { value: 0 } } },
      { _id: "B" as never, countryId: "US", economic: { povertyRate: { value: 20 } } },
      { _id: "C" as never, countryId: "UK", economic: { povertyRate: { value: 90 } } },
    ]);
    const result = await processFormulaGrants(db, 1000, "US");
    expect(result).toEqual({ A: 14.5, B: 170.5 });
    expect(Object.values(result).reduce((a, b) => a + b, 0)).toBe(
      formulaGrantPool(1000, formulaGrants)
    );
  });
  it("uses population when there is no poverty population and never creates NaN", () => {
    expect(
      allocateFormulaGrants(1000, formulaGrants, [
        { id: "A", population: 100, povertyRate: 0 },
        { id: "B", population: 300, povertyRate: 0 },
      ])
    ).toEqual({ A: 46.25, B: 138.75 });
    expect(grantPovertyRate(0)).toBe(0);
    expect(grantPovertyRate(undefined)).toBe(12);
  });
  it("reconciles regional services without compounding on reseed", () => {
    const first = openingRegionalGrantBudget({
      revenue: 100,
      oldGrant: 10,
      newGrant: 30,
      spending: { education: 60, other: 40 },
    });
    expect(first).toEqual({
      revenue: 120,
      byCategory: { education: 72, other: 48 },
      spending: 120,
      surplus: 0,
    });
    expect(
      openingRegionalGrantBudget({
        revenue: first.revenue,
        oldGrant: 30,
        newGrant: 30,
        spending: first.byCategory,
      })
    ).toEqual(first);
  });
});
