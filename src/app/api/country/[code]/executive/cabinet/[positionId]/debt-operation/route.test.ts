// Collection-only cabinet authority checks; action and outcome rollback use paidCreation.atomic.test.
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (
    db: import("mongodb").Db,
    work: (db: import("mongodb").Db) => Promise<Response>
  ) => work(db),
}));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { getCalendarDayInTimezone } from "@/lib/time/dailyReset";

const charId = new ObjectId();

let memberDoc: any;
let opDoc: any;

vi.mock("@/lib/api/requireAuth", () => ({
  requireAuth: vi.fn(async () => ({
    ok: true,
    user: { isAdmin: false, character: { _id: charId } },
  })),
}));
vi.mock("@/lib/gameState", () => ({ getGameState: vi.fn(async () => ({ currentTurn: 200 })) }));

const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
const findOneAndUpdate = vi.fn(async () => ({
  ...memberDoc,
  ministerialActions: memberDoc.ministerialActions - 1,
}));
const opsUpdateOne = vi.fn(async () => ({ modifiedCount: 1 }));

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(async () => ({ collection: () => ({}) })),
}));
vi.mock("@/lib/db/collections/cabinetMembers", () => ({
  getCabinetMembersCollection: () => ({
    findOne: async () => memberDoc,
    updateOne,
    findOneAndUpdate,
  }),
}));
vi.mock("@/lib/db/collections/treasuryOperations", () => ({
  getTreasuryOperationsCollection: () => ({
    findOne: async () => opDoc,
    updateOne: opsUpdateOne,
  }),
}));

import { POST } from "./route";

function call(code = "us", positionId = "secretary_of_treasury") {
  return POST(new Request("http://t", { method: "POST", body: "{}" }), {
    params: Promise.resolve({ code, positionId }),
  });
}

beforeEach(() => {
  memberDoc = {
    _id: new ObjectId(),
    countryId: "US",
    positionId: "secretary_of_treasury",
    characterId: charId,
    characterName: "Sec",
    ministerialActions: 2,
    lastMinisterialActionResetDay: getCalendarDayInTimezone(new Date()),
  };
  opDoc = null;
  updateOne.mockClear();
  findOneAndUpdate.mockClear();
  opsUpdateOne.mockClear();
});

describe.each([true, false])("POST debt-operation (acting=%s)", (acting) => {
  beforeEach(() => {
    memberDoc.acting = acting;
  });

  it("refuses a non-holder without spending an action or launching an operation", async () => {
    memberDoc.characterId = new ObjectId();
    expect((await call()).status).toBe(403);
    expect(updateOne).not.toHaveBeenCalled();
    expect(opsUpdateOne).not.toHaveBeenCalled();
  });
  it("404 for a non-finance seat", async () => {
    const res = await call("us", "secretary_of_energy");
    expect(res.status).toBe(404);
  });

  it("launches: decrements an action and writes activeOp", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.actionsRemaining).toBe(1);
    expect(json.expiresTurn).toBe(212); // 200 + DEBT_OP_DURATION_TURNS(12)
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: memberDoc._id,
        lastMinisterialActionResetDay: memberDoc.lastMinisterialActionResetDay,
        ministerialActions: { $gte: 1 },
      },
      { $inc: { ministerialActions: -1 } },
      expect.any(Object)
    );
    expect(opsUpdateOne).toHaveBeenCalledWith(
      { _id: "US" },
      expect.objectContaining({
        $set: expect.objectContaining({
          activeOp: expect.objectContaining({ launchedTurn: 200, expiresTurn: 212 }),
        }),
      }),
      { upsert: true }
    );
  });

  it("409 when an operation is already active", async () => {
    opDoc = { _id: "US", activeOp: { expiresTurn: 999 }, cooldownUntilTurn: 0 };
    const res = await call();
    expect(res.status).toBe(409);
  });

  it("409 while in cooldown", async () => {
    opDoc = { _id: "US", activeOp: null, cooldownUntilTurn: 250 };
    const res = await call();
    expect(res.status).toBe(409);
  });

  it("400 with no actions left", async () => {
    memberDoc.ministerialActions = 0;
    const res = await call();
    expect(res.status).toBe(400);
  });
});
