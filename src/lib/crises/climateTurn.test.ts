import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { processClimateFeedbackTurn, type ClimateFeedbackState } from "./climateTurn";

describe("global climate feedback turn", () => {
  it("samples region emissions once per year and does not count a replay twice", async () => {
    const db = createMockDb();
    let stored: ClimateFeedbackState | null = null;
    db.collection("climateFeedbackState").findOne.mockImplementation(async () => stored);
    db.collection("climateFeedbackState").updateOne.mockImplementation(
      async (_filter: unknown, update: { $set: Omit<ClimateFeedbackState, "_id"> }) => {
        stored = { _id: "world", ...update.$set };
      }
    );
    db.collection("states").find.mockReturnValue({
      project: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        { _id: "A", countryId: "BR", population: 10 },
        { _id: "B", countryId: "BR", population: 30 },
        { _id: "federal", population: 40 },
      ]),
    });
    db.collection("federalBudget")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: "br_federal",
          countryId: "BR",
          gdp: 960_000,
          spending: { byCategory: { environment: 8_000 } },
        },
      ]);
    db.collection("stateMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "A", environment: { carbonEmissions: { value: 2 } } },
        { _id: "B", environment: { carbonEmissions: { value: 10 } } },
        { _id: "federal", environment: { carbonEmissions: { value: 60 } } },
      ]),
    });

    expect(await processClimateFeedbackTurn(db as unknown as Db, 47)).toBe(0);
    expect(await processClimateFeedbackTurn(db as unknown as Db, 48)).toBeCloseTo(0.018);
    expect((stored as { globalTonsPerCapita: number } | null)?.globalTonsPerCapita).toBe(7);
    expect(await processClimateFeedbackTurn(db as unknown as Db, 48)).toBeCloseTo(0.018);
    expect(db.collectionMocks.climateFeedbackState!.updateOne).toHaveBeenCalledTimes(1);
    expect(await processClimateFeedbackTurn(db as unknown as Db, 96)).toBeCloseTo(0.036);
  });

  it("preserves old saves when no comparable carbon observations exist", async () => {
    const db = createMockDb();
    db.collection("climateFeedbackState").findOne.mockResolvedValue({
      _id: "world",
      pressure: 0.1,
      globalTonsPerCapita: 8,
      lastMeasuredTurn: 48,
    });
    expect(await processClimateFeedbackTurn(db as unknown as Db, 96)).toBe(0.1);
    expect(db.collectionMocks.climateFeedbackState!.updateOne).not.toHaveBeenCalled();
  });

  it("reads politicalMetrics stewardship and energy sector clean share when stateMetrics is empty", async () => {
    const db = createMockDb();
    let stored: ClimateFeedbackState | null = null;
    db.collection("climateFeedbackState").findOne.mockImplementation(async () => stored);
    db.collection("climateFeedbackState").updateOne.mockImplementation(
      async (_filter: unknown, update: { $set: Omit<ClimateFeedbackState, "_id"> }) => {
        stored = { _id: "world", ...update.$set };
      }
    );
    db.collection("states").find.mockReturnValue({
      project: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        { _id: "A", countryId: "US", population: 50 },
        { _id: "B", countryId: "DE", population: 50 },
      ]),
    });
    db.collection("politicalMetrics").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "A", values: { "environment.stewardship": 25 } },
        { _id: "B", values: { "environment.stewardship": 75 } },
      ]),
    });
    db.collection("corporateSectors").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          sectorType: "energy",
          strategyId: "coal",
          stateId: "A",
          countryId: "US",
          capitalStock: 100,
        },
        {
          sectorType: "energy",
          strategyId: "wind",
          stateId: "B",
          countryId: "DE",
          capitalStock: 100,
        },
      ]),
    });

    const pressure = await processClimateFeedbackTurn(db as unknown as Db, 48, {
      startingYear: 2027,
    });
    expect(pressure).toBeGreaterThan(0.2);
    expect(db.collectionMocks.climateFeedbackState!.updateOne).toHaveBeenCalledTimes(1);
    expect((stored as ClimateFeedbackState | null)?.globalTonsPerCapita).toBeGreaterThan(8);
  });
});

describe("seeded climate pressure", () => {
  it("opens the 2027 world on 0.20 and leaves other presets at zero", async () => {
    const db = createMockDb();
    db.collection("climateFeedbackState").findOne.mockResolvedValue(null);
    expect(await processClimateFeedbackTurn(db as unknown as Db, 5, { startingYear: 2027 })).toBe(
      0.2
    );
    expect(await processClimateFeedbackTurn(db as unknown as Db, 5, { startingYear: 2019 })).toBe(
      0
    );
    expect(await processClimateFeedbackTurn(db as unknown as Db, 5)).toBe(0);
  });
});
