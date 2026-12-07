import { describe, expect, it } from "vitest";
import { type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { migration } from "./2026-12-01-funded-price-pace-decouple";

describe("funded price pace decouple migration", () => {
  it("upgrades legacy 0.02 default to 0.04 published pace and 0.025 scarcity pace", async () => {
    const db = createInMemoryDb();
    await db.collection("gameConfig").insertOne({
      _id: "default",
      producerPriceMaxMove: 0.02,
      producerPriceMaxMultiplier: 3,
    });

    const first = await migration.execute(db as unknown as Db, { dryRun: false });
    expect(first.documentsUpdated).toBe(1);
    await expect(db.collection("gameConfig").findOne({ _id: "default" })).resolves.toMatchObject({
      producerPriceMaxMove: 0.04,
      producerScarcityMaxMove: 0.025,
      producerPriceMaxMultiplier: 3,
    });

    // Re-running is a no-op (idempotent).
    const second = await migration.execute(db as unknown as Db, { dryRun: false });
    expect(second.documentsUpdated).toBe(0);
  });

  it("preserves custom operator producerPriceMaxMove values", async () => {
    const db = createInMemoryDb();
    await db.collection("gameConfig").insertOne({
      _id: "default",
      producerPriceMaxMove: 0.05,
    });

    const result = await migration.execute(db as unknown as Db, { dryRun: false });
    expect(result.documentsUpdated).toBe(0);
    await expect(db.collection("gameConfig").findOne({ _id: "default" })).resolves.toMatchObject({
      producerPriceMaxMove: 0.05,
    });
  });

  it("is a no-op in dry-run mode or when gameConfig is absent", async () => {
    const emptyDb = createInMemoryDb();
    const emptyRes = await migration.execute(emptyDb as unknown as Db, { dryRun: false });
    expect(emptyRes.documentsScanned).toBe(0);
    expect(emptyRes.documentsUpdated).toBe(0);

    const db = createInMemoryDb();
    await db.collection("gameConfig").insertOne({
      _id: "default",
      producerPriceMaxMove: 0.02,
    });
    const dryRes = await migration.execute(db as unknown as Db, { dryRun: true });
    expect(dryRes.documentsUpdated).toBe(0);
    await expect(db.collection("gameConfig").findOne({ _id: "default" })).resolves.toMatchObject({
      producerPriceMaxMove: 0.02,
    });
  });
});
