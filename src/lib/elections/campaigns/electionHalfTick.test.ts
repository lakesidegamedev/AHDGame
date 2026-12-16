import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const accumulate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const primaries = vi.hoisted(() => vi.fn().mockResolvedValue(0));

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/turn/primaryResolution", () => ({
  accumulateGeneralElectionVotes: accumulate,
  recordPrimarySnapshots: primaries,
}));

import { runElectionHalfTick } from "./electionHalfTick";

describe("runElectionHalfTick", () => {
  const now = new Date("2026-10-08T20:30:00Z");
  let memory: ReturnType<typeof createInMemoryDb>;
  let db: Db;

  beforeEach(() => {
    memory = createInMemoryDb();
    db = memory as unknown as Db;
    memory.seed("gameState", [{ _id: "current", currentTurn: 50, isActive: true }]);
    accumulate.mockReset().mockResolvedValue(undefined);
    primaries.mockClear();
  });

  it("banks the early half of the coming turn for live races", async () => {
    expect(await runElectionHalfTick(now, db)).toBe(51);
    expect(accumulate).toHaveBeenCalledWith(now, 51, undefined, { slice: "early", db });
    expect(primaries).toHaveBeenCalledWith(now, 51, undefined, { slice: "early", db });
  });

  it("still banks primaries when a general race fails, then reports the failure", async () => {
    accumulate.mockRejectedValueOnce(new Error("ranked tally lost its revision"));
    await expect(runElectionHalfTick(now, db)).rejects.toThrow("ranked tally lost its revision");
    expect(primaries).toHaveBeenCalledOnce();
    expect(await runElectionHalfTick(now, db)).toBeNull();
    expect(await gameStateCollection(db).findOne({ _id: "current" })).toMatchObject({
      isProcessing: false,
    });
  });

  it.each([
    ["the world is inactive", { isActive: false }],
    ["a turn holds the lock", { isProcessing: true }],
    ["turns already run every 30 minutes", { fastMode: true }],
  ])("does nothing when %s", async (_label, override) => {
    await gameStateCollection(db).updateOne({ _id: "current" }, { $set: override });
    expect(await runElectionHalfTick(now, db)).toBeNull();
    expect(accumulate).not.toHaveBeenCalled();
    expect(primaries).not.toHaveBeenCalled();
  });
});
