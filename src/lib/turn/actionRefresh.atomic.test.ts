import { ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/mongodb";
import type { Character } from "@/lib/db/types";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { drainDeferredTurnWork } from "./deferredTurnWork";
import { processActionRefresh } from "./actionRefresh";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const TURN = 7;

function fixture() {
  const { db, memory } = createTransactionalMemoryDb();
  const character = {
    _id: new ObjectId(),
    countryId: "US",
    homeState: "CA",
    actions: 5,
    politicalInfluence: 30,
    favorability: 50,
    infamy: 0,
  } as Character;
  const npp = { _id: new ObjectId(), countryId: "US", politicalInfluence: 30, favorability: 50 };
  memory.seed("gameState", [{ _id: "current", worldEpochId: "fixture", currentTurn: TURN }]);
  memory.seed("characters", [character]);
  memory.seed("npps", [npp]);
  vi.mocked(getDb).mockResolvedValue(db);
  return {
    memory,
    refresh: () => processActionRefresh([character], null, new Date(0), TURN),
    actors: () => ({
      character: memory.collections.get("characters")!.docs[0],
      npp: memory.collections.get("npps")!.docs[0],
    }),
    receipts: () => memory.collections.get("bankMoneyMoves")!.docs.map((row) => row.sourceKey),
  };
}

afterEach(async () => {
  await drainDeferredTurnWork();
});

describe("action refresh settlement", () => {
  it.each(["characters", "npps"])("replays only the failed %s settlement", async (lane) => {
    const world = fixture();
    const fault = withInjectedCrash(world.memory, {
      collection: "bankMoneyMoves",
      op: "insertOne",
      matches: ([receipt]) => (receipt as { sourceKey: string }).sourceKey === `${lane}:${TURN}`,
      onCall: 1,
      afterWrite: true,
    });
    vi.mocked(getDb).mockResolvedValue(fault.db);

    await expect(world.refresh()).rejects.toThrow("crash after bankMoneyMoves.insertOne");
    const other = lane === "characters" ? "npps" : "characters";
    expect(world.receipts()).toEqual([`${other}:${TURN}`]);
    const partial = world.actors();
    expect(partial.character.actions).toBe(lane === "characters" ? 5 : 9);
    expect(partial.npp.politicalInfluence).toBeCloseTo(lane === "npps" ? 30 : 29.775);

    await world.refresh();
    expect(world.receipts().sort()).toEqual([`characters:${TURN}`, `npps:${TURN}`]);
    const complete = world.actors();
    expect(complete.character.actions).toBe(9);
    expect(complete.character.actionGrantLog).toHaveLength(1);
    expect(complete.character.politicalInfluence).toBeCloseTo(29.775);
    expect(complete.npp.politicalInfluence).toBeCloseTo(29.775);

    const snapshot = JSON.stringify(complete);
    await world.refresh();
    expect(JSON.stringify(world.actors())).toBe(snapshot);
    expect(world.receipts()).toHaveLength(2);
  });

  it("uses a turn-scoped receipt as proof that both actor types settled", async () => {
    const world = fixture();
    world.memory.seed("bankMoneyMoves", [
      {
        _id: `turn-value:fixture:actor-stat-refresh:${TURN}`,
        kind: "turn-value-settlement",
        phase: "actor-stat-refresh",
        status: "applied",
        worldId: "fixture",
        turn: TURN,
      },
    ]);

    await world.refresh();
    expect(world.actors().character.actions).toBe(5);
    expect(world.actors().npp.politicalInfluence).toBe(30);
    expect(world.receipts()).toEqual([undefined]);
  });
});
