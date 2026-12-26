import { ObjectId, type Db } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  filterGlobalAlertsForUser,
  getCachedActiveGlobalAlertsRaw,
  invalidateGlobalAlertsCache,
  resetGlobalAlertsCacheForTests,
} from "./loadActiveGlobalAlerts";

function makeDb(databaseName: string, docs: unknown[]) {
  const toArray = vi.fn().mockResolvedValue(docs);
  const limit = vi.fn(() => ({ toArray }));
  const sort = vi.fn(() => ({ limit }));
  const find = vi.fn(() => ({ sort }));
  const db: Db = {
    databaseName,
    collection: vi.fn(() => ({ find })),
  } as never;
  return { db, find, toArray };
}

afterEach(() => {
  resetGlobalAlertsCacheForTests();
});

describe("loadActiveGlobalAlerts", () => {
  it("caches raw active alerts per dbName, filters per user, and strips dismissedByUserIds", async () => {
    const userA = new ObjectId();
    const userB = new ObjectId();
    const now = Date.now();
    const alert = {
      _id: new ObjectId(),
      kind: "mass-cascade" as const,
      countryCode: "US",
      insolventCorpCount: 3,
      emittedAtTurn: 10,
      emittedAtRealtimeMs: now - 1000,
      expiresAtRealtimeMs: now + 60_000,
      dismissedByUserIds: [userA],
    };
    const { db, find } = makeDb("world_alerts_test", [alert]);

    const first = await getCachedActiveGlobalAlertsRaw(db);
    const second = await getCachedActiveGlobalAlertsRaw(db);
    expect(find).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);

    expect(filterGlobalAlertsForUser(first, userA.toString(), now)).toEqual([]);
    const dtoB = filterGlobalAlertsForUser(first, userB.toString(), now);
    expect(dtoB).toHaveLength(1);
    expect(dtoB[0].countryCode).toBe("US");
    expect("dismissedByUserIds" in dtoB[0]).toBe(false);

    invalidateGlobalAlertsCache("world_alerts_test");
    await getCachedActiveGlobalAlertsRaw(db);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("skips caching when db.databaseName is empty", async () => {
    const { db, find } = makeDb("", []);
    await getCachedActiveGlobalAlertsRaw(db);
    await getCachedActiveGlobalAlertsRaw(db);
    expect(find).toHaveBeenCalledTimes(2);
  });
});
