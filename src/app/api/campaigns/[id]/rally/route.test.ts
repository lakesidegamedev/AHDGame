import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { SUPPORT_RALLY_FULL_VALUE } from "@/lib/elections/engine/electionFormulaFactors";
import { buildRallyAccrualEntry } from "@/lib/elections/campaigns/supportAccrual";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/elections/raceWireEmit", () => ({ emitRallyWire: vi.fn() }));

describe("one-shot rallies", () => {
  const campaignId = new ObjectId();
  const electionId = new ObjectId();
  const candidateId = new ObjectId();
  const characterId = new ObjectId();
  let db: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: {
        userId: new ObjectId().toString(),
        hasCharacter: true,
        character: { _id: characterId, countryId: "US" },
      },
    } as never);
    db.collection("campaigns").findOne.mockResolvedValue({
      _id: campaignId,
      electionId,
      candidateId: characterId,
      actions: 20,
    });
    db.collection("elections").findOne.mockResolvedValue({
      _id: electionId,
      countryId: "US",
      electionType: "president",
      status: "active",
    });
    db.collection("electionCandidates").findOne.mockResolvedValue({
      _id: candidateId,
      support: 20,
    });
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 7, isActive: true });
  });

  function submit() {
    return POST(new Request("http://localhost", { method: "POST" }), {
      params: Promise.resolve({ id: campaignId.toString() }),
    });
  }

  it("claims the turn and updates current Support in the same Mongo operation", async () => {
    const candidates = db.collection("electionCandidates");
    candidates.findOneAndUpdate.mockResolvedValue({ support: 100 });
    const response = await submit();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ nextSupport: 100 });
    const [filter, pipeline] = candidates.findOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      _id: candidateId,
      status: "active",
      $or: [{ lastRallyTurn: null }, { lastRallyTurn: { $lt: 7 } }],
    });
    expect(pipeline[0].$set).toMatchObject({
      lastRallyTurn: 7,
      support: {
        $min: [100, { $max: [0, { $add: [{ $ifNull: ["$support", 50] }, expect.any(Number)] }] }],
      },
      supportAccrual: { $concatArrays: expect.any(Array) },
    });
  });

  it("preserves Support granted after the candidate was read", async () => {
    const memory = createInMemoryDb();
    memory.seed("campaigns", [
      { _id: campaignId, electionId, candidateId: characterId, actions: 20 },
    ]);
    memory.seed("elections", [
      { _id: electionId, countryId: "US", electionType: "president", status: "active" },
    ]);
    memory.seed("electionCandidates", [
      {
        _id: candidateId,
        electionId,
        characterId,
        status: "active",
        support: 20,
      },
    ]);
    memory.seed("gameState", [{ _id: "current", currentTurn: 7, isActive: true }]);
    vi.mocked(getDb).mockResolvedValue(memory as unknown as Db);
    const candidates = memory.collection("electionCandidates");
    const applyRally = candidates.findOneAndUpdate.bind(candidates);
    vi.spyOn(candidates, "findOneAndUpdate").mockImplementationOnce(async (...args) => {
      await candidates.updateOne({ _id: candidateId }, { $inc: { support: 10 } });
      return applyRally(...args);
    });
    const response = await submit();
    const expected = 30 + buildRallyAccrualEntry(SUPPORT_RALLY_FULL_VALUE).immediateBump;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ nextSupport: expected });
    expect(candidates.docs[0]).toMatchObject({ support: expected, lastRallyTurn: 7 });
  });

  it("refuses a paused world before charging actions or modifying Support", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 7, isActive: false });
    const response = await submit();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "game_paused" });
    expect(db.collection("campaigns").updateOne).not.toHaveBeenCalled();
    expect(db.collection("electionCandidates").findOneAndUpdate).not.toHaveBeenCalled();
  });
});
