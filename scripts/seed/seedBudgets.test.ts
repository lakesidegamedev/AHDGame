import type { Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { closeDb, connectDb } from "../utils/db";
import { seedBudgets } from "./seedBudgets";

vi.mock("../utils/db", () => ({
  connectDb: vi.fn(),
  closeDb: vi.fn(),
}));

function setup(storedPreset?: string) {
  const db = createInMemoryDb();
  db.seed("gameState", [
    { _id: "other", preset: "2020-default" },
    ...(storedPreset === undefined ? [] : [{ _id: "current", preset: storedPreset }]),
  ]);
  db.seed("states", [
    { _id: "TX", countryId: "US", population: 1000, gdp: 50 },
    { _id: "IE_DUB", countryId: "IE", population: 1000, gdp: 50 },
    { _id: "LONDON", countryId: "UK", population: 1000, gdp: 50 },
  ]);
  vi.mocked(connectDb).mockResolvedValue(db as unknown as Db);
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SEED_PRESET", undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("standalone budget seeder", () => {
  it.each([
    ["2020-default", "1953-default"],
    ["", "1953-default"],
    ["toString", "1953-default"],
    [undefined, "2020-default"],
  ])("rejects invalid presets before database writes (override %s)", async (override, stored) => {
    vi.stubEnv("SEED_PRESET", override);
    const db = setup(stored);
    const collection = vi.spyOn(db, "collection");

    await expect(seedBudgets()).rejects.toThrow("Unknown seed preset");
    if (override !== undefined) {
      expect(connectDb).not.toHaveBeenCalled();
    } else {
      expect(collection.mock.calls).toEqual([["gameState"]]);
      expect(closeDb).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["1953-default", undefined, 1953, 1953],
    ["1953-default", "2019-default", 2020, 2023],
    [undefined, undefined, 2020, 2023],
  ])(
    "seeds initialized national and regional books (stored %s, override %s)",
    async (stored, override, usFiscalYear, ieFiscalYear) => {
      const db = setup(stored);
      vi.stubEnv("SEED_PRESET", override);

      await seedBudgets();

      const taxRates = Object.fromEntries(
        [
          "incomeTaxLow",
          "incomeTaxMiddle",
          "incomeTaxHigh",
          "capitalGainsTaxLow",
          "capitalGainsTaxMiddle",
          "capitalGainsTaxHigh",
        ].map((key) => [key, expect.any(Number)])
      );
      const national = db.collection("federalBudget").docs;
      const regional = db.collection("stateBudgets").docs;
      for (const [budgets, id, fiscalYear] of [
        [national, "federal", usFiscalYear],
        [national, "IE", ieFiscalYear],
        [regional, "TX", usFiscalYear],
        [regional, "IE_DUB", ieFiscalYear],
      ] as const) {
        expect(budgets.find((budget) => budget._id === id)).toMatchObject({
          fiscalYear,
          taxRates,
        });
      }
      expect(closeDb).toHaveBeenCalledTimes(1);
    }
  );

  it("keeps enterprise IDs on repeated seeding", async () => {
    const db = setup("2019-default");
    await seedBudgets();

    const corporations = db.collection("corporations");
    const sectors = db.collection("corporateSectors");
    expect(sectors.docs).toHaveLength(1);
    const corporationIds = corporations.docs.map(({ _id }) => _id);
    const sectorId = sectors.docs[0]._id;

    await seedBudgets();

    expect(corporations.docs.map(({ _id }) => _id)).toEqual(corporationIds);
    expect(sectors.docs.map(({ _id }) => _id)).toEqual([sectorId]);
  });
});
