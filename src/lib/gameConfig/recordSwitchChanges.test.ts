import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { recordSwitchChanges } from "./recordSwitchChanges";

describe("recordSwitchChanges", () => {
  let memory: InMemoryDb;
  let db: Db;
  const read = () =>
    memory.collection("gameConfig").findOne({ _id: "default" }) as unknown as Promise<GameConfig>;
  const rows = () =>
    memory.collection("adminLogs").find({}).toArray() as unknown as Promise<
      { action: string; details: string; switchChanges: Record<string, unknown> }[]
    >;
  const playTurn = async (turn: number) => recordSwitchChanges(db, await read(), turn);
  const set = (fields: Record<string, unknown>) =>
    memory.collection("gameConfig").updateOne({ _id: "default" }, { $set: fields });

  beforeEach(async () => {
    memory = createInMemoryDb();
    db = memory as unknown as Db;
    await memory
      .collection("gameConfig")
      .insertOne({ _id: "default", fomcEnabled: true, wideEconomyStage: 1 } as never);
  });

  it("writes down the starting settings once, then stays quiet", async () => {
    await playTurn(10);
    await playTurn(11);
    const log = await rows();
    expect(log).toHaveLength(1);
    expect(log[0]!.switchChanges).toEqual({
      turn: 10,
      startedFrom: { fomcEnabled: true, wideEconomyStage: 1 },
    });
  });

  it("records a change made outside the admin pages, with its turn", async () => {
    await playTurn(10);
    await set({ wideEconomyStage: 2, retailV2Enabled: true });
    await playTurn(11);
    await playTurn(12);
    const log = await rows();
    expect(log).toHaveLength(2);
    expect(log[1]).toMatchObject({
      action: "game_switches_changed",
      details: "Turn 11: retailV2Enabled: not set to true; wideEconomyStage: 1 to 2",
    });
  });

  it("repeats the row next turn if saving the reading fails, and never throws", async () => {
    await playTurn(10);
    await set({ wideEconomyStage: 2 });
    const broken = {
      collection: (name: string) =>
        name === "gameConfig"
          ? { updateOne: () => Promise.reject(new Error("down")) }
          : memory.collection(name),
    } as unknown as Db;
    await expect(recordSwitchChanges(broken, await read(), 11)).resolves.toBeUndefined();
    await playTurn(12);
    expect((await rows()).map((row) => row.switchChanges.turn)).toEqual([10, 11, 12]);
  });

  it("does nothing without a config", async () => {
    await recordSwitchChanges(db, null, 1);
    expect(await rows()).toEqual([]);
  });
});
