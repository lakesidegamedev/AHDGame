import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
  sleep,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";

const mocks = vi.hoisted(() => ({
  db: null as import("mongodb").Db | null,
  holder: null as ObjectId | null,
  pause: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => mocks.db }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: async () => ({
    ok: true,
    user: { isAdmin: false, character: { _id: mocks.holder } },
  }),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => {
    await mocks.pause();
    return { currentTurn: 100 };
  },
}));
import { POST } from "./route";

const suite = REAL_MONGO_ENABLED ? describe : describe.skip;
suite("cabinet setting appointment race", () => {
  let fixture: IsolatedMongod;
  beforeAll(async () => {
    fixture = await startIsolatedMongod("ahd-directive-race-", { replicaSet: "rs0" });
    const host = new URL(fixture.uri).host;
    await fixture.client
      .db("admin")
      .command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host }] } });
    for (let i = 0; i < 80; i++) {
      const hello = await fixture.client.db("admin").command({ hello: 1 });
      if (hello.isWritablePrimary) break;
      await sleep(250);
    }
    mocks.db = fixture.db;
  }, 45000);
  afterAll(async () => {
    if (fixture) await stopIsolatedMongod(fixture);
  });
  it("retries against a replacement minister and does not change settings or complete a directive", async () => {
    const oldHolder = new ObjectId();
    const newHolder = new ObjectId();
    const memberId = new ObjectId();
    mocks.holder = oldHolder;
    await fixture.db
      .collection("cabinetMembers")
      .insertOne({
        _id: memberId,
        countryId: "US",
        positionId: "secretary_of_treasury",
        characterId: oldHolder,
      });
    await fixture.db
      .collection("cabinetDirectives")
      .insertOne({
        countryId: "US",
        positionId: "secretary_of_treasury",
        memberId,
        ministerCharacterId: oldHolder,
        status: "accepted",
      });
    let release!: () => void;
    let reached!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let calls = 0;
    mocks.pause.mockImplementation(async () => {
      if (++calls === 1) {
        reached();
        await held;
      }
    });
    const work = POST(
      new Request("http://localhost/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tierSetting: "expansionary" }),
      }),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) }
    );
    await ready;
    await fixture.db
      .collection("cabinetMembers")
      .updateOne({ _id: memberId }, { $set: { characterId: newHolder } });
    release();
    expect((await work).status).toBe(403);
    expect(await fixture.db.collection("cabinetSettings").countDocuments({})).toBe(0);
    expect(
      await fixture.db.collection("cabinetDirectives").countDocuments({ status: "completed" })
    ).toBe(0);
  }, 45000);
});
