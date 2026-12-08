import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const userId = new ObjectId();
const characterId = new ObjectId();
const memberId = new ObjectId();

function post(body: Record<string, unknown>, country = "US") {
  return import("./route").then(({ POST }) =>
    POST(
      new Request(`http://localhost/api/whitehouse/cabinet/resign?country=${country}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    )
  );
}

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  for (const name of ["characters", "cabinetMembers"]) {
    db.collection(name);
  }

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);

  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: userId.toString() },
  } as never);

  const { checkRateLimit } = await import("@/lib/api/rateLimit");
  vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);

  db.collectionMocks["characters"]!.findOne.mockResolvedValue({
    _id: characterId,
    userId,
    name: "Sitting Secretary",
  });
  db.collectionMocks["cabinetMembers"]!.findOne.mockResolvedValue({
    _id: memberId,
    countryId: "US",
    positionId: "secretary_of_treasury",
    characterId,
    characterName: "Sitting Secretary",
  });
});

describe("POST /api/whitehouse/cabinet/resign", () => {
  it("lets a seated member resign their own seat", async () => {
    const res = await post({ positionId: "secretary_of_treasury" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      message: "You have resigned as Secretary of the Treasury",
    });
    expect(db.collectionMocks["cabinetMembers"]!.deleteOne).toHaveBeenCalledWith({
      _id: memberId,
      characterId,
    });
  });

  it("clears currentOffice only when it still names the vacated seat", async () => {
    await post({ positionId: "secretary_of_treasury" });
    expect(db.collectionMocks["characters"]!.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: characterId,
        "currentOffice.positionId": "secretary_of_treasury",
      }),
      expect.objectContaining({
        $set: expect.objectContaining({ currentOffice: null }),
      })
    );
  });

  it("refuses to resign a seat another character holds", async () => {
    db.collectionMocks["cabinetMembers"]!.findOne.mockResolvedValue({
      _id: memberId,
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: new ObjectId(),
      characterName: "Someone Else",
    });

    const res = await post({ positionId: "secretary_of_treasury" });
    expect(res.status).toBe(403);
    expect(db.collectionMocks["cabinetMembers"]!.deleteOne).not.toHaveBeenCalled();
  });

  it("refuses a vacant seat", async () => {
    db.collectionMocks["cabinetMembers"]!.findOne.mockResolvedValue(null);

    const res = await post({ positionId: "secretary_of_treasury" });
    expect(res.status).toBe(403);
    expect(db.collectionMocks["cabinetMembers"]!.deleteOne).not.toHaveBeenCalled();
  });

  it("refuses an NPP-held seat, which has no player to resign it", async () => {
    db.collectionMocks["cabinetMembers"]!.findOne.mockResolvedValue({
      _id: memberId,
      countryId: "US",
      positionId: "secretary_of_treasury",
      characterId: null,
      characterName: "Caretaker Minister",
      isNPP: true,
    });

    const res = await post({ positionId: "secretary_of_treasury" });
    expect(res.status).toBe(403);
    expect(db.collectionMocks["cabinetMembers"]!.deleteOne).not.toHaveBeenCalled();
  });

  it("reports a conflict when a concurrent removal wins the seat", async () => {
    db.collectionMocks["cabinetMembers"]!.deleteOne.mockResolvedValue({ deletedCount: 0 });

    const res = await post({ positionId: "secretary_of_treasury" });
    expect(res.status).toBe(409);
    expect(db.collectionMocks["characters"]!.updateOne).not.toHaveBeenCalled();
  });

  it("refuses a position id that belongs to another country's cabinet", async () => {
    const res = await post({ positionId: "defence_secretary" });
    expect(res.status).toBe(400);
    expect(db.collectionMocks["cabinetMembers"]!.deleteOne).not.toHaveBeenCalled();
  });

  it("refuses an unknown country", async () => {
    const res = await post({ positionId: "secretary_of_treasury" }, "ZZ");
    expect(res.status).toBe(400);
    expect(db.collectionMocks["cabinetMembers"]!.findOne).not.toHaveBeenCalled();
  });
});
