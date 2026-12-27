import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { bulkOps, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { seedStateResourceCapacity } from "./seedStateResourceCapacity";
import { getStateResourceCapacity } from "@/lib/seeds/reference/stateResourceCapacity";
import { buildColdWarRepublicPreset } from "@/lib/countries/ru/data/coldWarRepublicPresets";

// seedStateResourceCapacity defaults to the "2019-default" preset; assert
// against the same scaled map the seed actually writes (headroom applied).
const SEEDED = getStateResourceCapacity("2019-default");

describe("seedStateResourceCapacity", () => {
  let db: MockDb;

  beforeEach(() => {
    db = createMockDb();
  });

  it("creates capacity docs for every state, including non-US regions added after runSeed", async () => {
    const states = [
      { _id: "TX", countryId: "US" },
      { _id: "SCO", countryId: "UK" },
      { _id: "HOK", countryId: "JP" },
      { _id: "DB", countryId: "CN" },
    ];
    db.collection("states").find.mockReturnValue({
      toArray: async () => states,
    });
    db.collection("stateResourceCapacity");

    const logs: string[] = [];
    await seedStateResourceCapacity(
      db as unknown as Db,
      false,
      (msg) => logs.push(msg),
      "2019-default"
    );

    const updates = bulkOps(db.collection("stateResourceCapacity").bulkWrite) as unknown as Array<
      [{ stateId?: string }, { $set?: { resources?: unknown } }]
    >;
    expect(updates).toHaveLength(states.length);
    // One round trip for the whole roster, not one per state.
    expect(db.collection("stateResourceCapacity").bulkWrite).toHaveBeenCalledTimes(1);

    const txCall = updates.find((call) => call[0]?.stateId === "TX");
    expect(txCall?.[1]?.$set?.resources).toEqual(SEEDED["US:TX"].resources);

    const scoCall = updates.find((call) => call[0]?.stateId === "SCO");
    expect(scoCall?.[1]?.$set?.resources).toEqual(SEEDED["UK:SCO"].resources);

    expect(logs.some((line) => line.includes("with capacity"))).toBe(true);
  });

  it.each(["1953-default", "1979-default"] as const)(
    "uses aggregated republic deposits for Soviet regions in %s",
    async (preset) => {
      const republics = buildColdWarRepublicPreset(preset);
      db.collection("states").find.mockReturnValue({
        toArray: async () => republics.map(({ id }) => ({ _id: id, countryId: "RU" })),
      });
      await seedStateResourceCapacity(db as unknown as Db, false, () => {}, preset);
      const updates = bulkOps(db.collection("stateResourceCapacity").bulkWrite) as unknown as Array<
        [{ stateId?: string }, { $set?: { countryId?: string; resources?: unknown } }]
      >;
      for (const republic of republics) {
        expect(updates.find(([filter]) => filter.stateId === republic.id)?.[1]?.$set).toMatchObject(
          {
            countryId: "RU",
            resources: republic.resources,
          }
        );
      }
    }
  );

  it("does not assign Soviet deposits to another owner or a modern preset", async () => {
    db.collection("states").find.mockReturnValue({
      toArray: async () => [{ _id: "SU_UKR", countryId: "UKR" }],
    });
    await seedStateResourceCapacity(db as unknown as Db, false, () => {}, "1953-default");
    const updates = bulkOps(db.collection("stateResourceCapacity").bulkWrite) as unknown as Array<
      [{ stateId?: string }, { $set?: { resources?: unknown } }]
    >;
    expect(updates[0][1].$set?.resources).toEqual({});
    db.collection("stateResourceCapacity").bulkWrite.mockClear();
    db.collection("states").find.mockReturnValue({
      toArray: async () => [{ _id: "SU_UKR", countryId: "RU" }],
    });
    await seedStateResourceCapacity(db as unknown as Db, false, () => {}, "2019-default");
    const modern = bulkOps(db.collection("stateResourceCapacity").bulkWrite) as unknown as Array<
      [{ stateId?: string }, { $set?: { resources?: unknown } }]
    >;
    expect(modern[0][1].$set?.resources).toEqual({});
  });

  it("ignores Cold-War-only Soviet SSR resource keys in 2027 Realpolitik Mode", async () => {
    const states = [
      { _id: "RU_EUR", countryId: "RU" },
      { _id: "RU_VOL", countryId: "RU" },
      { _id: "RU_SIB", countryId: "RU" },
    ];
    db.collection("states").find.mockReturnValue({
      toArray: async () => states,
    });
    db.collection("stateResourceCapacity");

    await seedStateResourceCapacity(db as unknown as Db, false, () => {}, "2027-default", "rp");

    const updates = bulkOps(db.collection("stateResourceCapacity").bulkWrite) as unknown as Array<
      [{ stateId?: string }, { $set?: { countryId?: string; resources?: Record<string, number> } }]
    >;
    expect(updates).toHaveLength(3);
    for (const row of updates) {
      expect(row[1].$set?.countryId).toBe("RU");
      expect(Object.keys(row[1].$set?.resources ?? {}).length).toBeGreaterThan(0);
    }
  });
});
