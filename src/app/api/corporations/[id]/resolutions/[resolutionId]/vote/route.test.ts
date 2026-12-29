import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn();
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const corporationId = new ObjectId();
const characterId = new ObjectId();
const resolutionId = "resolution-1";

const params = {
  params: Promise.resolve({
    id: corporationId.toHexString(),
    resolutionId,
  }),
};

function request(body: unknown) {
  return new Request(
    `http://localhost/api/corporations/${corporationId.toHexString()}/resolutions/${resolutionId}/vote`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
}

function corporation(overrides: Record<string, unknown> = {}) {
  return {
    _id: corporationId,
    shareholders: [{ characterId, shares: 60 }],
    resolutions: [
      {
        id: resolutionId,
        title: "Set a dividend policy",
        kind: "dividend",
        proposerCharacterId: characterId,
        proposerName: "Holder",
        openedTurn: 0,
        closesTurn: 10,
        status: "open",
        votes: {},
        snapshotShares: { [characterId.toHexString()]: 60 },
        snapshotTotalShares: 60,
      },
    ],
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
  vi.mocked(getCharacterByUserId).mockResolvedValue({ _id: characterId } as never);
  const { getGameState } = await import("@/lib/gameState");
  vi.mocked(getGameState).mockResolvedValue({ currentTurn: 5 } as never);
});

describe("POST /api/corporations/[id]/resolutions/[resolutionId]/vote", () => {
  it("weights a vote by snapshot shares", async () => {
    const { POST } = await import("./route");
    const response = await POST(request({ vote: "yes" }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      tally: { yes: 60, no: 0, castShares: 60, quorumMet: true },
      myVote: "yes",
    });
    expect(db.collectionMocks["corporations"]!.updateOne).toHaveBeenCalledWith(
      {
        _id: corporationId,
        resolutions: {
          $elemMatch: { id: resolutionId, status: "open", closesTurn: { $gt: 5 } },
        },
      },
      { $set: { [`resolutions.$.votes.${characterId.toHexString()}`]: "yes" } }
    );
  });

  it("refuses a holder with no snapshot shares", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue(
      corporation({
        resolutions: [
          {
            ...corporation().resolutions[0],
            snapshotShares: { someoneElse: 60 },
          },
        ],
      })
    );
    const { POST } = await import("./route");
    const response = await POST(request({ vote: "yes" }), params);
    expect(response.status).toBe(403);
  });

  it("refuses a vote after the window closes", async () => {
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 10 } as never);
    const { POST } = await import("./route");
    const response = await POST(request({ vote: "yes" }), params);
    expect(response.status).toBe(409);
  });
});
