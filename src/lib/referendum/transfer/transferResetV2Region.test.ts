import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { buildOpeningRegionalBoards1991 } from "@/lib/resetFinance/openingRegionalBoards1991";
import { buildOpeningLawBoards1991 } from "@/lib/resetLegislation/openingBoards1991";
import { buildOpeningMetricSnapshots1991 } from "@/lib/resetMetrics/seedOpening1991";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { transferCededResetV2Region } from "./transferResetV2Region";

const worldId = "treaty-world";

function liveCollection<T extends { _id: string; worldId: string }>(source: T) {
  const rows = new Map([[source._id, source]]);
  return {
    rows,
    findOne: vi.fn(async ({ _id, worldId }: { _id: string; worldId: string }) => {
      const row = rows.get(_id);
      return row?.worldId === worldId ? row : null;
    }),
    replaceOne: vi.fn(async (_selector: unknown, row: T) => rows.set(row._id, row)),
    deleteOne: vi.fn(async ({ _id }: { _id: string }) => rows.delete(_id)),
  };
}

function worldFixture() {
  const metric = buildOpeningMetricSnapshots1991(worldId, 1).find((row) => row._id === "US:WA")!;
  const law = buildOpeningLawBoards1991(worldId, 1).find((row) => row._id === "US:WA")!;
  const finance = buildOpeningRegionalBoards1991(worldId, 1).find((row) => row._id === "US:WA")!;
  const gameState = {
    preset: "2027-default",
    resetWorldId: worldId,
    metricsSystemVersion: "v2",
    legislationSystemVersion: "v2",
    resetVersionSeeds: Object.fromEntries(
      (["metrics", "legislation"] as const).map((system) => [
        system,
        {
          worldId,
          revision: RESET_V2_SEED_REVISION[system],
          sourceTurn: 1,
          completedAt: new Date().toISOString(),
          verificationHash: `verified-${system}`,
          countries: ["US", "CA"],
        },
      ])
    ),
  };
  const collections = {
    gameState: { findOne: async () => gameState },
    resetMetricSnapshots: liveCollection(metric),
    resetLawOpeningBoards: liveCollection(law),
    resetRegionalOpeningBoards: liveCollection(finance),
  };
  const db = { collection: (name: keyof typeof collections) => collections[name] } as unknown as Db;
  return { db, collections, metric, law, finance };
}

describe("treaty regional v2 books", () => {
  it("moves each active book and converts monetary values to the receiving currency", async () => {
    const { db, collections, metric, finance } = worldFixture();
    const scale = 1.25;
    await transferCededResetV2Region(db, "WA", "US", "CA", scale);
    const movedMetric = collections.resetMetricSnapshots.rows.get("CA:WA")!;
    const movedLaw = collections.resetLawOpeningBoards.rows.get("CA:WA")!;
    const movedFinance = collections.resetRegionalOpeningBoards.rows.get("CA:WA")!;
    expect(movedMetric).toMatchObject({ countryId: "CA", regionId: "WA", worldId });
    expect(movedMetric.observations["02"].value).toBe(metric.observations["02"].value! * scale);
    expect(movedMetric.observations["19"]).toEqual(metric.observations["19"]);
    expect(Object.values(movedLaw.references).every((row) => row.country === "CA")).toBe(true);
    expect(movedFinance.annualSpending).toBe(finance.annualSpending * scale);
    expect(collections.resetMetricSnapshots.rows.has("US:WA")).toBe(false);
    expect(collections.resetLawOpeningBoards.rows.has("US:WA")).toBe(false);
    expect(collections.resetRegionalOpeningBoards.rows.has("US:WA")).toBe(false);
  });

  it("leaves the source books in place if a required regional record is missing", async () => {
    const { db, collections } = worldFixture();
    collections.resetRegionalOpeningBoards.rows.delete("US:WA");
    await expect(transferCededResetV2Region(db, "WA", "US", "CA", 1)).rejects.toThrow(
      "Missing transferable law or fiscal board"
    );
    expect([...collections.resetMetricSnapshots.rows.keys()]).toEqual(["US:WA"]);
    expect([...collections.resetLawOpeningBoards.rows.keys()]).toEqual(["US:WA"]);
  });
});
