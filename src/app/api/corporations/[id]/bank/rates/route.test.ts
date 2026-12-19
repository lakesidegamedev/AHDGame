import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));

describe("PUT /api/corporations/[id]/bank/rates", () => {
  let db: MockDb;
  let corpId: ObjectId;
  let userId: ObjectId;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("gameConfig");
    db.collection("corporations");
    db.collection("gameState");
    db.collection("centralBanks");
    db.collection("bankingLaws");
    corpId = new ObjectId();
    userId = new ObjectId();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
    });
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentTurn: 10,
    });
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue(null);
    db.collectionMocks.bankingLaws!.findOne.mockResolvedValue(null);
    db.collectionMocks.corporations!.findOne.mockResolvedValue({
      _id: corpId,
      name: "Red Star",
      userId,
      ceoId: userId,
      liquidCapital: 50_000_000,
      bankCharter: {
        type: "investment",
        status: "active",
        currency: "USD",
        charteredTurn: 1,
        postedCapital: 10_000_000,
        depositOffset: -1,
        lendingOffset: 1.95,
      },
    });
    db.collectionMocks.corporations!.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });

    const { requireAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString(), isAdmin: false },
    } as never);
  });

  it("accepts a lending-only body from an investment charter and writes only the lending offset", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(
      new Request(`http://localhost/api/corporations/${corpId}/bank/rates`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lendingOffset: 2.5 }),
      }),
      { params: Promise.resolve({ id: corpId.toString() }) }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      depositOffset: -1,
      lendingOffset: 2.5,
    });

    const [, update] = db.collectionMocks.corporations!.updateOne.mock.calls[0];
    const set = (update as { $set: Record<string, unknown> }).$set;
    expect(set["bankCharter.lendingOffset"]).toBe(2.5);
    expect(set["bankCharter.depositOffset"]).toBeUndefined();
  });

  it("refuses a deposit offset sent for an investment charter", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(
      new Request(`http://localhost/api/corporations/${corpId}/bank/rates`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ depositOffset: 0, lendingOffset: 2.5 }),
      }),
      { params: Promise.resolve({ id: corpId.toString() }) }
    );
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });
});
