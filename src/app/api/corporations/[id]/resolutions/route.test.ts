import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn();
  return { getCachedGameStateCore: vi.fn(), getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const corporationId = new ObjectId();
const characterId = new ObjectId();

const params = { params: Promise.resolve({ id: corporationId.toHexString() }) };

function request(body?: unknown) {
  return new Request(
    `http://localhost/api/corporations/${corporationId.toHexString()}/resolutions`,
    {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }
  );
}

function corporation(overrides: Record<string, unknown> = {}) {
  return {
    _id: corporationId,
    shareholders: [{ characterId, shares: 60 }],
    resolutions: [],
    ...overrides,
  };
}

function resolution(overrides: Record<string, unknown> = {}) {
  return {
    id: "resolution-1",
    title: "Set a dividend policy",
    kind: "dividend",
    proposerCharacterId: characterId,
    proposerName: "Holder",
    openedTurn: 0,
    closesTurn: 2,
    status: "open",
    votes: { [characterId.toHexString()]: "yes" },
    snapshotShares: { [characterId.toHexString()]: 60 },
    snapshotTotalShares: 60,
    ...overrides,
  };
}

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("corporations");
  db.collectionMocks["corporations"]!.findOne.mockResolvedValue(corporation());
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getAuthUser } = await import("@/lib/auth");
  vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
  const { getCharacterByUserId } = await import("@/lib/db/characterLookup");
  vi.mocked(getCharacterByUserId).mockResolvedValue({
    _id: characterId,
    name: "Holder",
  } as never);
  const { getCachedGameStateCore } = await import("@/lib/gameState");
  vi.mocked(getCachedGameStateCore).mockResolvedValue({ currentTurn: 1 } as never);
});

describe("GET /api/corporations/[id]/resolutions", () => {
  it("closes an expired resolution and persists the outcome", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue(
      corporation({ resolutions: [resolution()] })
    );
    const { getCachedGameStateCore } = await import("@/lib/gameState");
    vi.mocked(getCachedGameStateCore).mockResolvedValue({ currentTurn: 2 } as never);
    const { GET } = await import("./route");
    const response = await GET(request(), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      resolutions: [{ open: false, outcome: "passed" }],
    });
    expect(db.collectionMocks["corporations"]!.updateOne).toHaveBeenCalledWith(
      { _id: corporationId },
      { $set: { resolutions: [expect.objectContaining({ status: "passed" })] } }
    );
  });
});

describe("POST /api/corporations/[id]/resolutions", () => {
  it("blocks a second proposal in the same quarter", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue(
      corporation({ resolutions: [resolution({ status: "passed", openedTurn: 1, closesTurn: 3 })] })
    );
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 4 } as never);
    const { POST } = await import("./route");
    const response = await POST(
      request({ kind: "dividend", title: "Advisory dividend policy" }),
      params
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("this quarter"),
    });
    expect(db.collectionMocks["corporations"]!.updateOne).not.toHaveBeenCalled();
  });

  it("opens one proposal in a new quarter with snapshot shares", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue(
      corporation({ resolutions: [resolution({ status: "passed", openedTurn: 0 })] })
    );
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 12 } as never);
    const { POST } = await import("./route");
    const response = await POST(
      request({ kind: "disclosure", title: "Disclose political donations" }),
      params
    );
    expect(response.status).toBe(200);
    const push = db.collectionMocks["corporations"]!.updateOne.mock.calls[0][1].$push.resolutions;
    expect(push).toMatchObject({
      kind: "disclosure",
      openedTurn: 12,
      closesTurn: 14,
      status: "open",
      snapshotShares: { [characterId.toHexString()]: 60 },
    });
  });

  it("refuses a non-shareholder", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue(
      corporation({ shareholders: [] })
    );
    const { POST } = await import("./route");
    const response = await POST(
      request({ kind: "ceo_pay", title: "Advisory CEO pay policy" }),
      params
    );
    expect(response.status).toBe(409);
  });
});
