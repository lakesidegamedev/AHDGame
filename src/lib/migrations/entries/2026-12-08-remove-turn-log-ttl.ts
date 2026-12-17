import { turnLogsCollection } from "@/lib/db/repositories/turnLogs";
import type { Migration } from "../types";

const OLD_INDEX_NAME = "createdAt_1";
const ONE_DAY_SECONDS = 24 * 60 * 60;

function missingIndexOrCollection(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 26 || code === 27;
}

export const migration: Migration = {
  id: "2026-12-08-remove-turn-log-ttl",
  description: "Remove the 24-hour turn log TTL after the hourly admin route stops creating it.",
  idempotent: true,
  async execute(db, { dryRun }) {
    const logs = turnLogsCollection(db);
    const indexes = await logs.indexes().catch((error: unknown) => {
      if (!missingIndexOrCollection(error)) throw error;
      return [];
    });
    const legacy = indexes.some(
      (index) =>
        index.name === OLD_INDEX_NAME &&
        Object.keys(index.key).length === 1 &&
        index.key.createdAt === 1 &&
        index.expireAfterSeconds === ONE_DAY_SECONDS
    );
    if (!legacy) return { notes: ["Legacy turn log TTL absent"] };
    if (dryRun) return { notes: ["Would drop the legacy 24-hour turn log TTL"] };

    try {
      await logs.dropIndex(OLD_INDEX_NAME);
      return { notes: ["Dropped the legacy 24-hour turn log TTL"] };
    } catch (error) {
      if (!missingIndexOrCollection(error)) throw error;
      return { notes: ["Legacy turn log TTL absent"] };
    }
  },
};
