import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn().mockResolvedValue({
    effectiveNow: new Date("2026-01-15T12:00:00.000Z"),
    currentTurn: 100,
    lastTurnProcessed: new Date("2026-01-15T11:00:00.000Z"),
    pausedAt: null,
    isActive: true,
  }),
}));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
  createNotifications: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
  CONGRESS_LIMITS: { maxRequests: 30, windowMs: 60_000 },
}));

function duplicateKeyError(message: string, keyPattern: Record<string, number>) {
  return Object.assign(new Error(message), { code: 11000, keyPattern });
}

let db: MockDb;

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();

  db.collection("electedOfficials");
  db.collection("characters");
  db.collection("cabinetNominations");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
});

describe("POST /api/whitehouse/cabinet/nominations", () => {
  it("treats a duplicate active-position insert as an existing nomination", async () => {
    const userId = new ObjectId();
    const presidentId = new ObjectId();
    const nomineeId = new ObjectId();

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);

    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      officeType: "president",
      characterId: presidentId,
    });
    db.collectionMocks["characters"]!.findOne.mockResolvedValueOnce({
      _id: presidentId,
      userId,
      name: "President Test",
      countryId: "US",
    }).mockResolvedValueOnce({
      _id: nomineeId,
      userId: new ObjectId(),
      name: "Cabinet Nominee",
      countryId: "US",
      party: "1",
    });
    db.collectionMocks["cabinetNominations"]!.updateMany.mockResolvedValue({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    } as never);
    db.collectionMocks["cabinetNominations"]!.insertOne.mockRejectedValue(
      duplicateKeyError(
        "E11000 duplicate key error collection: cabinetNominations index: unique_active_cabinet_nomination_per_position dup key",
        { countryId: 1, positionId: 1 }
      )
    );

    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/whitehouse/cabinet/nominations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          positionId: "secretary_of_state",
          nomineeCharacterId: nomineeId.toString(),
        }),
      })
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: "An active nomination for this cabinet position already exists",
    });

    const { createNotification, createNotifications } = await import("@/lib/notifications");
    expect(createNotification).not.toHaveBeenCalled();
    expect(createNotifications).not.toHaveBeenCalled();
  });

  async function postAsPresident(
    body: Record<string, string>,
    nominee: { kind: "character" } | { kind: "npp"; countryId?: string }
  ) {
    const userId = new ObjectId();
    const presidentId = new ObjectId();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);
    db.collection("npps");
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      officeType: "president",
      characterId: presidentId,
    });
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: presidentId,
      userId,
      name: "President Test",
      countryId: "US",
    });
    if (nominee.kind === "npp") {
      const nppId = new ObjectId(body.nomineeNppId);
      db.collectionMocks["npps"]!.findOne.mockResolvedValue({
        _id: nppId,
        name: "NPP Nominee",
        party: "1",
        countryId: nominee.countryId ?? "US",
      });
    }
    db.collectionMocks["cabinetNominations"]!.updateMany.mockResolvedValue({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    } as never);
    const { POST } = await import("./route");
    return POST(
      new Request("http://localhost/api/whitehouse/cabinet/nominations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionId: "secretary_of_state", ...body }),
      })
    );
  }

  it("accepts an NPP nominee and stores the npp mode", async () => {
    const nppId = new ObjectId();
    db.collectionMocks["cabinetNominations"]!.insertOne.mockResolvedValue({
      acknowledged: true,
      insertedId: new ObjectId(),
    } as never);

    const res = await postAsPresident({ nomineeNppId: nppId.toString() }, { kind: "npp" });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true });
    const stored = db.collectionMocks["cabinetNominations"]!.insertOne.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(stored.nomineeMode).toBe("npp");
    expect((stored.nomineeNppId as ObjectId).toString()).toBe(nppId.toString());
    expect(stored.nomineeCharacterId).toBeNull();
    expect(stored.nomineeCharacterName).toBe("NPP Nominee");
  });

  it("notifies every senator in one batched insert", async () => {
    const nppId = new ObjectId();
    const senatorUsers = [new ObjectId(), new ObjectId(), new ObjectId()];
    db.collectionMocks["cabinetNominations"]!.insertOne.mockResolvedValue({
      acknowledged: true,
      insertedId: new ObjectId(),
    } as never);
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(
      createAsyncIterableCursor(senatorUsers.map(() => ({ characterId: new ObjectId() })))
    );
    db.collectionMocks["characters"]!.find.mockReturnValue(
      createAsyncIterableCursor(senatorUsers.map((userId) => ({ _id: new ObjectId(), userId })))
    );

    const res = await postAsPresident({ nomineeNppId: nppId.toString() }, { kind: "npp" });

    expect(res.status).toBe(200);
    const { createNotification, createNotifications } = await import("@/lib/notifications");
    expect(createNotification).not.toHaveBeenCalled();
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const batch = vi.mocked(createNotifications).mock.calls[0][0];
    expect(batch.map((n) => n.userId.toString())).toEqual(senatorUsers.map((u) => u.toString()));
    expect(batch.every((n) => n.metadata?.type === "cabinet_nomination")).toBe(true);
  });

  it("seats a Chief of Staff without a Senate vote", async () => {
    const nppId = new ObjectId();
    db.collectionMocks["cabinetNominations"]!.insertOne.mockResolvedValue({
      acknowledged: true,
      insertedId: new ObjectId(),
    } as never);
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(
      createAsyncIterableCursor([{ characterId: new ObjectId() }])
    );

    const res = await postAsPresident(
      { positionId: "chief_of_staff", nomineeNppId: nppId.toString() },
      { kind: "npp" }
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      message: expect.stringMatching(/no senate vote/i),
    });
    const stored = db.collectionMocks["cabinetNominations"]!.insertOne.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    // The window closes on the current turn, so the next lifecycle pass seats them.
    expect(stored.votingEndsOnTurn).toBe(100);
    const { createNotifications } = await import("@/lib/notifications");
    expect(createNotifications).not.toHaveBeenCalled();
    expect(db.collectionMocks["electedOfficials"]!.find).not.toHaveBeenCalled();
  });

  it("appoints a Canadian nominee directly while Canada's Senate is a placeholder", async () => {
    const nppId = new ObjectId();
    const userId = new ObjectId();
    const presidentId = new ObjectId();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);
    db.collection("npps");
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      officeType: "president",
      characterId: presidentId,
    });
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: presidentId,
      userId,
      name: "Grace Santos",
      countryId: "CA",
    });
    db.collectionMocks["npps"]!.findOne.mockResolvedValue({
      _id: nppId,
      name: "NPP Nominee",
      party: "1",
      countryId: "CA",
    });
    db.collectionMocks["cabinetNominations"]!.updateMany.mockResolvedValue({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    } as never);
    db.collectionMocks["cabinetNominations"]!.insertOne.mockResolvedValue({
      acknowledged: true,
      insertedId: new ObjectId(),
    } as never);

    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/whitehouse/cabinet/nominations?country=CA", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          positionId: "minister_of_finance",
          nomineeNppId: nppId.toString(),
        }),
      })
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      message: expect.stringMatching(/no senate vote/i),
    });
    const stored = db.collectionMocks["cabinetNominations"]!.insertOne.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(stored.countryId).toBe("CA");
    expect(stored.votingEndsOnTurn).toBe(100);
    // Replacing a nomination withdraws only this country's earlier ones.
    expect(db.collectionMocks["cabinetNominations"]!.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ countryId: "CA", positionId: "minister_of_finance" }),
      expect.anything()
    );
    const { createNotifications } = await import("@/lib/notifications");
    expect(createNotifications).not.toHaveBeenCalled();
    expect(db.collectionMocks["electedOfficials"]!.find).not.toHaveBeenCalled();
  });

  it("rejects a body with both nominee ids", async () => {
    const res = await postAsPresident(
      { nomineeCharacterId: new ObjectId().toString(), nomineeNppId: new ObjectId().toString() },
      { kind: "character" }
    );
    expect(res.status).toBe(400);
  });

  it("rejects a body with neither nominee id", async () => {
    const res = await postAsPresident({}, { kind: "character" });
    expect(res.status).toBe(400);
  });

  it("returns 404 for an unknown NPP", async () => {
    db.collection("npps");
    const userId = new ObjectId();
    const presidentId = new ObjectId();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      officeType: "president",
      characterId: presidentId,
    });
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: presidentId,
      userId,
      name: "President Test",
      countryId: "US",
    });
    db.collectionMocks["npps"]!.findOne.mockResolvedValue(null);

    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/whitehouse/cabinet/nominations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          positionId: "secretary_of_state",
          nomineeNppId: new ObjectId().toString(),
        }),
      })
    );
    expect(res.status).toBe(404);
  });

  it("rejects a cross-country NPP nominee", async () => {
    const res = await postAsPresident(
      { nomineeNppId: new ObjectId().toString() },
      { kind: "npp", countryId: "UK" }
    );
    expect(res.status).toBe(400);
  });
});

describe("cabinet versus central bank eligibility", () => {
  it.each(["chair", "governor"])(
    "rejects a sitting US %s before withdrawing or creating nominations",
    async (role) => {
      const userId = new ObjectId();
      const presidentId = new ObjectId();
      const nomineeId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toString() },
      } as never);
      db.collectionMocks.electedOfficials.findOne.mockResolvedValue({ characterId: presidentId });
      db.collectionMocks.characters.findOne
        .mockResolvedValueOnce({ _id: presidentId, userId, countryId: "US" })
        .mockResolvedValueOnce({
          _id: nomineeId,
          userId: new ObjectId(),
          countryId: "US",
          name: "Nominee",
        });
      db.collection("centralBanks");
      db.collectionMocks.centralBanks.find.mockReturnValue(
        createAsyncIterableCursor([
          {
            countryId: "US",
            chairCharacterId: role === "chair" ? nomineeId : null,
            fomcBoard:
              role === "governor" ? [{ occupantType: "player", characterId: nomineeId }] : [],
          },
        ]) as never
      );
      const { POST } = await import("./route");
      const res = await POST(
        new Request("http://localhost/api/whitehouse/cabinet/nominations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            positionId: "secretary_of_state",
            nomineeCharacterId: nomineeId.toString(),
          }),
        })
      );
      expect(res.status).toBe(400);
      expect(db.collectionMocks.cabinetNominations.updateMany).not.toHaveBeenCalled();
      expect(db.collectionMocks.cabinetNominations.insertOne).not.toHaveBeenCalled();
    }
  );
});
