import type { Db, MongoClient } from "mongodb";
import { retentionConfig } from "@/lib/config/retention";

const MB = 1024 ** 2;
const QUERY_TIMEOUT_MS = 2_000;
const CONCURRENCY = 8;
const ADMIN_CACHE_MS = 5 * 60_000;

function mb(bytes: unknown): number | null {
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes >= 0 ? bytes / MB : null;
}

export async function readStorageHealth(db: Db) {
  const limits = {
    collectionCount: retentionConfig.collectionCountWarning(),
    collectionStorageMb: retentionConfig.collectionStorageWarningMb(),
    mongoFreeDiskMb: retentionConfig.mongoFreeDiskWarningMb(),
  };
  const [inventory, stats] = await Promise.all([
    db
      .listCollections({ type: "collection" }, { nameOnly: true, timeoutMS: QUERY_TIMEOUT_MS })
      .toArray()
      .catch(() => null),
    db.command({ dbStats: 1 }, { timeoutMS: QUERY_TIMEOUT_MS }).catch(() => null),
  ]);

  const collections = [];
  for (let offset = 0; offset < (inventory?.length ?? 0); offset += CONCURRENCY) {
    const group = await Promise.all(
      (inventory ?? []).slice(offset, offset + CONCURRENCY).map(async ({ name }) => {
        const item = await db
          .command({ collStats: name }, { timeoutMS: QUERY_TIMEOUT_MS })
          .catch(() => null);
        const documentCount = typeof item?.count === "number" ? item.count : null;
        const storageMb = mb(item?.totalSize);
        return {
          name,
          documentCount,
          storageMb,
          overCount: documentCount !== null && documentCount >= limits.collectionCount,
          overStorage: storageMb !== null && storageMb >= limits.collectionStorageMb,
        };
      })
    );
    collections.push(...group);
  }

  const totalMb = mb(stats?.fsTotalSize);
  const usedMb = mb(stats?.fsUsedSize);
  const freeMb = totalMb === null || usedMb === null ? null : Math.max(0, totalMb - usedMb);
  return {
    limits,
    inventoryAvailable: inventory !== null,
    collections: collections.sort((a, b) => (b.storageMb ?? -1) - (a.storageMb ?? -1)),
    mongoDisk: {
      totalMb,
      usedMb,
      freeMb,
      lowSpace: freeMb !== null && freeMb < limits.mongoFreeDiskMb,
    },
  };
}

export type StorageHealth = Awaited<ReturnType<typeof readStorageHealth>>;

type CacheEntry = { reading: Promise<StorageHealth>; expiresAt: number };
const adminReadings = new WeakMap<MongoClient, Map<string, CacheEntry>>();

export function readAdminStorageHealth(db: Db): Promise<StorageHealth> {
  let readings = adminReadings.get(db.client);
  if (!readings) {
    readings = new Map();
    adminReadings.set(db.client, readings);
  }
  const cached = readings.get(db.databaseName);
  if (cached && Date.now() < cached.expiresAt) return cached.reading;

  const entry = {
    expiresAt: Infinity,
    reading: readStorageHealth(db).finally(() => {
      entry.expiresAt = Date.now() + ADMIN_CACHE_MS;
    }),
  };
  readings.set(db.databaseName, entry);
  return entry.reading;
}
