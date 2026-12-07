import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

const f = createTransactionalMemoryDb();
vi.mock("@/lib/mongodb", () => ({ getDb: async () => f.db }));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: async () => ({ currentTurn: 50, effectiveNow: new Date("2026-01-03") }),
}));
vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: async () => null }));
import { GET } from "./route";

describe("GET Senate expulsion motions", () => {
  it("leaves even expired motions unchanged for the turn job", async () => {
    const id = new ObjectId(),
      seat = new ObjectId();
    f.memory.seed("senateExpulsions", [
      {
        _id: id,
        seatId: seat,
        status: "voting",
        targetName: "Senator",
        state: "CA",
        senateClass: 1,
        reason: "Reason",
        filedByName: "Senator",
        endsOnTurn: 10,
        openedTurn: 1,
        votes: {},
      },
    ]);
    f.memory.seed("electedOfficials", []);
    expect((await GET()).status).toBe(200);
    expect((await f.db.collection("senateExpulsions").findOne({ _id: id }))?.status).toBe("voting");
  });
  it("returns every open motion while limiting closed history", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      _id: new ObjectId(),
      seatId: new ObjectId(),
      status: i < 25 ? "voting" : "failed",
      targetName: "Senator",
      state: "CA",
      senateClass: 1,
      reason: "Reason",
      filedByName: "Senator",
      endsOnTurn: 10,
      openedTurn: i,
      votes: {},
    }));
    await f.db.collection("senateExpulsions").deleteMany({});
    f.memory.seed("senateExpulsions", rows);
    f.memory.seed("electedOfficials", []);
    const response = await GET();
    const payload = await response.json();
    expect(payload.motions.filter((m: { status: string }) => m.status === "voting")).toHaveLength(
      25
    );
    expect(payload.motions.filter((m: { status: string }) => m.status === "failed")).toHaveLength(
      20
    );
  });
});
