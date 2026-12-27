import type { Db } from "mongodb";
import { unwrapBoundDb } from "./sessionDbUnwrap";

interface DbWithOptionalClient {
  client?: object;
  databaseName?: string;
}

/**
 * Bounded Map with insertion-order LRU eviction.
 * `get` promotes the accessed key to most-recently-used; `set` evicts the
 * oldest key(s) when size exceeds `maxEntries`.
 */
export class BoundedLruMap<K, V> extends Map<K, V> {
  constructor(private readonly maxEntries: number) {
    super();
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError("BoundedLruMap maxEntries must be a positive integer");
    }
  }

  override get(key: K): V | undefined {
    const value = super.get(key);
    if (value !== undefined || super.has(key)) {
      super.delete(key);
      super.set(key, value as V);
    }
    return value;
  }

  override set(key: K, value: V): this {
    if (super.has(key)) {
      super.delete(key);
    }
    super.set(key, value);
    while (super.size > this.maxEntries) {
      const oldestKey = super.keys().next().value;
      if (oldestKey === undefined) break;
      super.delete(oldestKey);
    }
    return this;
  }

  prune(shouldRemove: (value: V, key: K) => boolean): number {
    let removed = 0;
    for (const [key, value] of this.entries()) {
      if (shouldRemove(value, key)) {
        super.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export interface DbScopedCache<T> {
  get(db: Db): T;
  peek(db: Db): T | undefined;
  set(db: Db, value: T): void;
  delete(db: Db): boolean;
  clear(): void;
}

/**
 * Cache scoped by stable `(MongoClient, databaseName)` identity instead of `Db`
 * wrapper object identity. Production `getDb()` returns a new `Db` wrapper on
 * every call, so `WeakMap<Db, ...>` achieves a 0% cross-request hit rate.
 *
 * Fake/in-memory `Db` handles without a `client` object fall back to per-handle
 * `WeakMap` keying so unit tests remain isolated.
 */
export function createDbScopedCache<T>(factory?: () => T): DbScopedCache<T> {
  let byClient = new WeakMap<object, Map<string, T>>();
  let byHandle = new WeakMap<object, T>();

  const resolve = (db: Db) => {
    const raw = unwrapBoundDb(db);
    const maybe: DbWithOptionalClient =
      raw && typeof raw === "object"
        ? {
            client:
              "client" in raw && raw.client && typeof raw.client === "object"
                ? raw.client
                : undefined,
            databaseName:
              "databaseName" in raw && typeof raw.databaseName === "string"
                ? raw.databaseName
                : undefined,
          }
        : {};
    if (maybe.client) {
      return { kind: "client" as const, client: maybe.client, dbName: maybe.databaseName ?? "" };
    }
    return { kind: "handle" as const, handle: raw };
  };

  const peek = (db: Db): T | undefined => {
    const key = resolve(db);
    if (key.kind === "client") {
      return byClient.get(key.client)?.get(key.dbName);
    }
    return byHandle.get(key.handle);
  };

  const set = (db: Db, value: T): void => {
    const key = resolve(db);
    if (key.kind === "client") {
      let bucket = byClient.get(key.client);
      if (!bucket) {
        bucket = new Map();
        byClient.set(key.client, bucket);
      }
      bucket.set(key.dbName, value);
    } else {
      byHandle.set(key.handle, value);
    }
  };

  const get = (db: Db): T => {
    const existing = peek(db);
    if (existing !== undefined) return existing;
    if (!factory) {
      throw new Error("createDbScopedCache.get() requires a factory function");
    }
    const created = factory();
    set(db, created);
    return created;
  };

  const del = (db: Db): boolean => {
    const key = resolve(db);
    if (key.kind === "client") {
      return byClient.get(key.client)?.delete(key.dbName) ?? false;
    }
    return byHandle.delete(key.handle);
  };

  const clear = (): void => {
    byClient = new WeakMap();
    byHandle = new WeakMap();
  };

  return { get, peek, set, delete: del, clear };
}
