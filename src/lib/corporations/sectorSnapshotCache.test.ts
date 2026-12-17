import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import {
  getWorldSectorSnapshot,
  invalidateSectorSnapshotCache,
  registerSectorCacheInvalidator,
} from "./sectorSnapshotCache";

function createSnapshotMockDb(
  sectors: Record<string, unknown>[],
  corps: Record<string, unknown>[]
) {
  const sectorsToArray = vi.fn().mockResolvedValue(sectors);
  const corpsToArray = vi.fn().mockResolvedValue(corps);
  const collections = new Map<string, { find: ReturnType<typeof vi.fn> }>([
    [
      "corporateSectors",
      {
        find: vi.fn().mockReturnValue({ toArray: sectorsToArray }),
      },
    ],
    [
      "corporations",
      {
        find: vi.fn().mockReturnValue({ toArray: corpsToArray }),
      },
    ],
  ]);

  const db = {
    collection: (name: string) => collections.get(name),
  } as unknown as Db;

  return { db, collections, sectorsToArray, corpsToArray };
}

describe("sectorSnapshotCache", () => {
  it("reuses world sector snapshot within the same turn and invalidates on write or turn change", async () => {
    const corpId = new ObjectId();
    const { db, collections } = createSnapshotMockDb(
      [{ _id: new ObjectId(), corporationId: corpId, stateId: "CA", sectorType: "manufacturing" }],
      [{ _id: corpId, name: "Acme", type: "manufacturing", countryId: "US" }]
    );
    const otherDb = createSnapshotMockDb([], []);
    const invalidator = vi.fn();
    registerSectorCacheInvalidator(invalidator);

    const first = await getWorldSectorSnapshot(db, 12);
    const second = await getWorldSectorSnapshot(db, 12);
    expect(first).toBe(second);
    expect(first.corpByIdForLookup.get(corpId.toString())?.name).toBe("Acme");
    expect(collections.get("corporateSectors")?.find).toHaveBeenCalledTimes(1);
    expect(collections.get("corporations")?.find).toHaveBeenCalledTimes(1);

    // Other db instances remain isolated.
    await getWorldSectorSnapshot(otherDb.db, 12);
    expect(otherDb.collections.get("corporateSectors")?.find).toHaveBeenCalledTimes(1);

    invalidateSectorSnapshotCache(db);
    expect(invalidator).toHaveBeenCalledWith(db);

    await getWorldSectorSnapshot(db, 12);
    expect(collections.get("corporateSectors")?.find).toHaveBeenCalledTimes(2);

    // Turn change also triggers a fresh snapshot load.
    await getWorldSectorSnapshot(db, 13);
    expect(collections.get("corporateSectors")?.find).toHaveBeenCalledTimes(3);
  });
});
