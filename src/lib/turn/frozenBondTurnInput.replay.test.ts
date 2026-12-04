import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";

const mocks = vi.hoisted(() => ({
  settle: vi.fn(),
  insertMany: vi.fn(),
  find: vi.fn(),
}));
vi.mock("./withTurnValueSettlement", () => ({ withTurnValueSettlement: mocks.settle }));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => ({ findOne: async () => ({ resetWorldId: "world" }) }),
}));
vi.mock("@/lib/db/repositories/bankMoneyMoves", () => ({
  bankMoneyMovesCollection: () => ({ insertMany: mocks.insertMany, find: mocks.find }),
}));

import { frozenBondTurnInput } from "./frozenBondTurnInput";

describe("frozen bond input fresh read", () => {
  const db = {} as Db;
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.insertMany.mockResolvedValue(undefined);
  });

  it("returns the committed callback's values without rereading chunks", async () => {
    mocks.settle.mockImplementation(async (_db, _name, _turn, work) => work(db));
    const values = [{ id: "fresh" }];
    expect(await frozenBondTurnInput(db, "bonds", 1, async () => values)).toBe(values);
    expect(mocks.find).not.toHaveBeenCalled();
  });

  it("loads the winning receipt's chunks after a competing transaction wins", async () => {
    mocks.settle.mockImplementation(async (_db, _name, _turn, work) => {
      const losingKeys = await work(db);
      return [...losingKeys];
    });
    mocks.find.mockReturnValue({
      toArray: async () => [{ _id: "bond-input:world:bonds:1:0", values: [{ id: "winner" }] }],
    });
    expect(await frozenBondTurnInput(db, "bonds", 1, async () => [{ id: "loser" }])).toEqual([
      { id: "winner" },
    ]);
    expect(mocks.find).toHaveBeenCalledOnce();
  });

  it("uses only the final callback's values when a transaction retries", async () => {
    mocks.settle.mockImplementation(async (_db, _name, _turn, work) => {
      await work(db);
      return work(db);
    });
    const load = vi
      .fn()
      .mockResolvedValueOnce([{ id: "aborted" }])
      .mockResolvedValueOnce([{ id: "committed" }]);
    expect(await frozenBondTurnInput(db, "bonds", 1, load)).toEqual([{ id: "committed" }]);
    expect(mocks.find).not.toHaveBeenCalled();
  });
});
