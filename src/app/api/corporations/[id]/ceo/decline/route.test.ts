import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({ resolveCorporation: vi.fn() }));

let db: MockDb;
const userId = new ObjectId();
const charId = new ObjectId();
const corpId = new ObjectId();

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporations");
  db.collection("corporationCeoVotes");
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: {
      userId: userId.toString(),
      character: { _id: charId },
    },
  } as never);
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: {
      _id: corpId,
      name: "Test Corp",
      pendingCeoCharacterId: charId,
      ceoVacant: true,
      ceoId: undefined,
      userId,
    },
  } as never);
});

describe("POST ceo/decline", () => {
  it("records the declined candidate until the board votes again", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/corporations/x/ceo/decline", { method: "POST" }),
      { params: Promise.resolve({ id: corpId.toString() }) }
    );
    expect(res.status).toBe(200);
    const [, update] = db.collectionMocks.corporations!.updateOne.mock.calls[0] as [
      unknown,
      { $set: Record<string, unknown>; $unset: Record<string, string> },
    ];
    expect(update.$set.ceoDeclinedCandidateId).toEqual(charId);
    expect(update.$unset).toEqual({
      pendingCeoCharacterId: "",
      ceoVoteOpenedTurn: "",
    });
    expect(db.collectionMocks.corporationCeoVotes!.deleteMany).toHaveBeenCalledWith({
      corporationId: corpId,
    });
  });
});
