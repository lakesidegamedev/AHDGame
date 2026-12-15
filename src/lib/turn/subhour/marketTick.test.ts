import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const { recompute, multipliers, snapshots } = vi.hoisted(() => ({
  recompute: vi.fn(),
  multipliers: vi.fn(),
  snapshots: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/turn/corporation/recomputeSharePrices", () => ({
  recomputeSharePricesAfterBondTurn: recompute,
}));
vi.mock("@/lib/corporations/applyPriceMultipliers", () => ({ applyPriceMultipliers: multipliers }));
vi.mock("@/lib/turn/stockExchangeSnapshot", () => ({
  generateStockExchangeSnapshots: snapshots,
}));

import { runMarketTick } from "./marketTick";

function fakeDb(state: Record<string, unknown>) {
  const memory = createInMemoryDb();
  memory.seed("gameState", [{ _id: "current", ...state }]);
  return memory as unknown as Db;
}

describe("runMarketTick", () => {
  const now = new Date("2026-10-09T20:15:00Z");
  beforeEach(() => {
    vi.clearAllMocks();
    recompute.mockResolvedValue({ corpsRepriced: 4, corpsSkipped: 1 });
    multipliers.mockResolvedValue({ updated: 4, pulseCount: 2 });
    snapshots.mockResolvedValue(undefined);
  });

  it("re-prices against the last completed turn, then sentiment, then snapshots", async () => {
    const db = fakeDb({ currentTurn: 56, isActive: true, isProcessing: false });
    const result = await runMarketTick(now, db);
    expect(result).toMatchObject({ turn: 56, corpsRepriced: 4, corpsSkipped: 1, pricesUpdated: 4 });
    expect(recompute).toHaveBeenCalledWith(56, db, { intraHour: true });
    expect(recompute.mock.invocationCallOrder[0]).toBeLessThan(
      multipliers.mock.invocationCallOrder[0]
    );
    expect(multipliers.mock.invocationCallOrder[0]).toBeLessThan(
      snapshots.mock.invocationCallOrder[0]
    );
    expect(snapshots).toHaveBeenCalledWith(56, db);
    expect(await gameStateCollection(db).findOne({ _id: "current" })).toMatchObject({
      isProcessing: false,
      lastMarketTickAt: now,
    });
  });

  it("deduplicates the slot and admits the next quarter hour", async () => {
    const db = fakeDb({ currentTurn: 56, isActive: true });
    const results = await Promise.all([runMarketTick(now, db), runMarketTick(now, db)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await runMarketTick(new Date(now.getTime() + 1_000), db)).toBeNull();
    expect(await runMarketTick(new Date(now.getTime() + 15 * 60_000), db)).not.toBeNull();
    expect(recompute).toHaveBeenCalledTimes(2);
  });

  it("leaves a replacement holder and world untouched after losing the fence", async () => {
    const db = fakeDb({ currentTurn: 56, isActive: true, resetWorldId: "world-a" });
    const state = gameStateCollection(db);
    const replacement = { resetWorldId: "world-b", processingHolderId: "new-holder" };
    recompute.mockImplementationOnce(async () => {
      await state.updateOne({ _id: "current" }, { $set: replacement });
      return { corpsRepriced: 4, corpsSkipped: 1 };
    });

    await expect(runMarketTick(now, db)).rejects.toThrow("Sub-hour tick lost its processing lock");
    const current = await state.findOne({ _id: "current" });
    expect(current).toMatchObject({ ...replacement, isProcessing: true });
    expect(current).not.toHaveProperty("lastMarketTickAt");
    expect(multipliers).not.toHaveBeenCalled();
  });

  it("skips an inactive world", async () => {
    const db = fakeDb({ currentTurn: 56, isActive: false });
    expect(await runMarketTick(now, db)).toBeNull();
    expect(recompute).not.toHaveBeenCalled();
  });

  it("skips while a live turn holds the lock", async () => {
    const db = fakeDb({
      currentTurn: 56,
      isActive: true,
      isProcessing: true,
      processingHeartbeatAt: new Date(now.getTime() - 60_000),
    });
    expect(await runMarketTick(now, db)).toBeNull();
    expect(recompute).not.toHaveBeenCalled();
  });

  it("skips a stale lock until the turn processor resolves it", async () => {
    const db = fakeDb({
      currentTurn: 56,
      isActive: true,
      isProcessing: true,
      processingHeartbeatAt: new Date(now.getTime() - 60 * 60_000),
    });
    expect(await runMarketTick(now, db)).toBeNull();
    expect(recompute).not.toHaveBeenCalled();
  });
});
