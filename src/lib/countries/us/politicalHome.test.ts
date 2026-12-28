import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadUsPoliticalStateIds } from "./politicalHome";
import { isUsResidentPoliticalRegion } from "@/lib/elections/statehoodAdmission";

describe("loadUsPoliticalStateIds in RP mode", () => {
  it("returns US macro-regions as admitted, political, and resident political IDs", async () => {
    const db = createInMemoryDb();
    db.seed("gameState", [
      { _id: "current", preset: "2027-default", currentYear: 2027, regionMode: "rp" },
    ]);
    db.seed("states", [
      { _id: "US_NE", countryId: "US", name: "Northeast" },
      { _id: "US_MW", countryId: "US", name: "Midwest" },
      { _id: "US_S", countryId: "US", name: "South" },
      { _id: "US_W", countryId: "US", name: "West" },
    ]);

    const result = await loadUsPoliticalStateIds(db as unknown as Db);
    const expected = ["US_NE", "US_MW", "US_S", "US_W"];

    expect([...result.admittedIds].sort()).toEqual([...expected].sort());
    expect([...result.politicalIds].sort()).toEqual([...expected].sort());
    expect([...result.residentPoliticalIds].sort()).toEqual([...expected].sort());

    for (const id of expected) {
      expect(isUsResidentPoliticalRegion(id, result.preset, result.admittedIds)).toBe(true);
    }
  });

  it("excludes US macro-regions transferred to another country via regionalAccession", async () => {
    const db = createInMemoryDb();
    db.seed("gameState", [
      { _id: "current", preset: "2027-default", currentYear: 2027, regionMode: "rp" },
    ]);
    db.seed("states", [
      {
        _id: "US_NE",
        countryId: "CA",
        name: "Northeast",
        regionalAccession: { fromCountryId: "US", toCountryId: "CA" },
      },
      { _id: "US_MW", countryId: "US", name: "Midwest" },
    ]);

    const result = await loadUsPoliticalStateIds(db as unknown as Db);

    expect(result.admittedIds.has("US_NE")).toBe(false);
    expect(result.politicalIds.has("US_NE")).toBe(false);
    expect(result.residentPoliticalIds.has("US_NE")).toBe(false);
    expect(isUsResidentPoliticalRegion("US_NE", result.preset, result.admittedIds)).toBe(false);

    expect(result.admittedIds.has("US_MW")).toBe(true);
    expect(isUsResidentPoliticalRegion("US_MW", result.preset, result.admittedIds)).toBe(true);
  });
});
