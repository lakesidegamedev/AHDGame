import type { Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { migration } from "./2026-12-08-remove-turn-log-ttl";

const legacy = { name: "createdAt_1", key: { createdAt: 1 }, expireAfterSeconds: 86400 };
const lookup = { name: "turnLogs_createdAt_turn", key: { createdAt: 1, turn: 1 } };

function fixture(initialIndexes: Record<string, unknown>[]) {
  let existing = initialIndexes;
  const indexes = vi.fn(async () => existing);
  const dropIndex = vi.fn(async (name: string) => {
    existing = existing.filter((index) => index.name !== name);
  });
  const collection = vi.fn(() => ({ indexes, dropIndex }));
  return { db: { collection } as unknown as Db, dropIndex, indexes };
}

describe("remove the old turn log TTL", () => {
  it("reports the planned change without deleting an index during dry run", async () => {
    const { db, dropIndex } = fixture([legacy, lookup]);
    await expect(migration.execute(db, { dryRun: true })).resolves.toEqual({
      notes: ["Would drop the legacy 24-hour turn log TTL"],
    });
    expect(dropIndex).not.toHaveBeenCalled();
  });

  it("only drops the exact TTL and does nothing on a second run", async () => {
    const { db, dropIndex, indexes } = fixture([legacy, lookup]);
    await migration.execute(db, { dryRun: false });
    await migration.execute(db, { dryRun: false });
    expect(dropIndex).toHaveBeenCalledExactlyOnceWith("createdAt_1");
    expect(await indexes()).toEqual([lookup]);
  });

  it.each([
    { name: "createdAt_1", key: { createdAt: 1 } },
    { ...legacy, expireAfterSeconds: 604800 },
    { ...legacy, key: { updatedAt: 1 } },
  ])("keeps a differently configured index %o", async (index) => {
    const { db, dropIndex } = fixture([index]);
    await migration.execute(db, { dryRun: false });
    expect(dropIndex).not.toHaveBeenCalled();
  });

  it("accepts a missing collection and surfaces unrelated index errors", async () => {
    const { db, indexes } = fixture([]);
    indexes.mockRejectedValueOnce({ code: 26 }).mockRejectedValueOnce({ code: 13 });
    await expect(migration.execute(db, { dryRun: false })).resolves.toEqual({
      notes: ["Legacy turn log TTL absent"],
    });
    await expect(migration.execute(db, { dryRun: false })).rejects.toEqual({ code: 13 });
  });
});
