import type { Db } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCachedGameStateCore,
  invalidateGameStateCache,
  resetGameStateCoreCacheForTests,
} from "./gameState";

function makeDb(databaseName: string, doc: unknown) {
  const findOne = vi.fn().mockResolvedValue(doc);
  const db: Db = {
    databaseName,
    collection: vi.fn(() => ({ findOne })),
  } as never;
  return { db, findOne };
}

afterEach(() => {
  resetGameStateCoreCacheForTests();
});

describe("getCachedGameStateCore", () => {
  it("caches per databaseName and clears on invalidateGameStateCache", async () => {
    const doc = {
      _id: "current",
      currentTurn: 42,
      currentYear: 2020,
      startingYear: 2019,
      preset: "2019-default",
    };
    const { db, findOne } = makeDb("world_core_test", doc);

    const a = await getCachedGameStateCore(db);
    const b = await getCachedGameStateCore(db);
    expect(a).toEqual(doc);
    expect(b).toEqual(doc);
    expect(findOne).toHaveBeenCalledTimes(1);

    invalidateGameStateCache("world_core_test");
    await getCachedGameStateCore(db);
    expect(findOne).toHaveBeenCalledTimes(2);
  });

  it("skips caching when databaseName is empty", async () => {
    const { db, findOne } = makeDb("", { _id: "current", currentTurn: 1 });
    await getCachedGameStateCore(db);
    await getCachedGameStateCore(db);
    expect(findOne).toHaveBeenCalledTimes(2);
  });
});
