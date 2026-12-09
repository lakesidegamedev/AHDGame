import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { POST as cabinetVote } from "./route";
import { POST as scotusVote } from "../../../../scotus/nominations/[id]/vote/route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/congress/clearWhippedVote", () => ({ clearWhippedFromVote: vi.fn() }));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn().mockResolvedValue({ currentTurn: 10, effectiveNow: new Date(0) }),
}));

describe.each([
  ["cabinetNominations", cabinetVote],
  ["scotusNominations", scotusVote],
] as const)("%s voting country", (collection, vote) => {
  let db: ReturnType<typeof createMockDb>;
  const characterId = new ObjectId();
  const id = new ObjectId();

  beforeEach(() => {
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: characterId.toString() },
    } as never);
    db.collection("characters").findOne.mockResolvedValue({ _id: characterId });
  });

  function submit() {
    return vote(
      new Request("http://localhost", { method: "POST", body: JSON.stringify({ vote: "for" }) }),
      { params: Promise.resolve({ id: id.toString() }) }
    );
  }

  it("refuses a foreign legislator before tallying", async () => {
    db.collection(collection).findOne.mockResolvedValue({
      countryId: "US",
      votingEndsAt: new Date(1000),
      votingEndsOnTurn: 20,
    });
    db.collection("electedOfficials").findOne.mockImplementation(
      async (filter: { $or?: unknown }) =>
        filter.$or ? null : { officeType: "senate", countryId: "BR" }
    );
    expect((await submit()).status).toBe(403);
    expect(db.collection(collection).updateOne).not.toHaveBeenCalled();
  });

  it("accepts an untagged legislator for a legacy US nomination", async () => {
    db.collection(collection).findOne.mockResolvedValue({
      votingEndsAt: new Date(1000),
      votingEndsOnTurn: 20,
    });
    db.collection("electedOfficials").findOne.mockResolvedValue({ officeType: "senate" });
    expect((await submit()).status).toBe(200);
    expect(db.collection("electedOfficials").findOne).toHaveBeenCalledWith(
      expect.objectContaining({ $or: [{ countryId: "US" }, { countryId: { $exists: false } }] })
    );
    expect(db.collection(collection).updateOne).toHaveBeenCalledOnce();
  });
});
