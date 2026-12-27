import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { BoundedLruMap, createDbScopedCache } from "./clientScopedCache";

describe("createDbScopedCache", () => {
  it("shares entries across distinct Db wrappers backed by the same MongoClient and databaseName", () => {
    const client = { id: "client-1" };
    const db1 = { client, databaseName: "ahd" } as unknown as Db;
    const db2 = { client, databaseName: "ahd" } as unknown as Db;
    const otherDb = { client, databaseName: "ahd_other" } as unknown as Db;

    const cache = createDbScopedCache(() => new Map<string, number>());
    cache.get(db1).set("k", 42);

    expect(cache.get(db2).get("k")).toBe(42);
    expect(cache.get(otherDb).get("k")).toBeUndefined();

    cache.delete(db2);
    expect(cache.peek(db1)).toBeUndefined();
  });

  it("isolates in-memory fake Db handles that have no client object", () => {
    const fake1 = { databaseName: "mem" } as unknown as Db;
    const fake2 = { databaseName: "mem" } as unknown as Db;
    const cache = createDbScopedCache(() => ({ hits: 0 }));

    cache.get(fake1).hits = 3;
    expect(cache.get(fake2).hits).toBe(0);
    cache.clear();
    expect(cache.get(fake1).hits).toBe(0);
  });
});

describe("BoundedLruMap", () => {
  it("evicts least-recently-used entries when exceeding maxEntries", () => {
    const lru = new BoundedLruMap<string, number>(2);
    lru.set("a", 1);
    lru.set("b", 2);
    expect(lru.get("a")).toBe(1); // refreshes "a"
    lru.set("c", 3); // evicts "b"
    expect(lru.has("b")).toBe(false);
    expect(lru.get("a")).toBe(1);
    expect(lru.get("c")).toBe(3);
  });

  it("prunes entries matching predicate", () => {
    const lru = new BoundedLruMap<string, number>(4);
    lru.set("old", 1);
    lru.set("new", 10);
    expect(lru.prune((v) => v < 5)).toBe(1);
    expect(lru.has("old")).toBe(false);
    expect(lru.get("new")).toBe(10);
  });
});
