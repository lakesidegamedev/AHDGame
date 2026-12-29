import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/gameState", () => ({
  getCachedGameStateCore: vi.fn(),
  getGameStateCore: vi.fn(),
}));
vi.mock("@/lib/db/characterLookup", () => ({
  getCharacterByUserId: vi.fn(),
  bulkFetchCharacterNames: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const electionId = new ObjectId();
const characterId = new ObjectId();
const aliceId = new ObjectId();
const bobId = new ObjectId();

function cursor<T>(docs: T[]) {
  return { limit: () => ({ toArray: async () => docs }) };
}

function request(body?: unknown) {
  return new Request(`http://localhost/api/elections/${electionId.toHexString()}/forecast`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const params = { params: Promise.resolve({ id: electionId.toHexString() }) };

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  for (const name of ["elections", "electionCandidates", "electionResultSnapshots"]) {
    db.collection(name);
  }
  db.collectionMocks["elections"]!.findOne.mockResolvedValue({
    _id: electionId,
    status: "active",
    endTurn: 10,
    electionType: "house",
    forecastLeague: {},
  });
  db.collectionMocks["elections"]!.find.mockReturnValue(cursor([]));
  db.collectionMocks["electionCandidates"]!.find.mockReturnValue(
    cursor([
      { _id: aliceId, characterName: "Alice", party: "D" },
      { _id: bobId, characterName: "Bob", party: "R" },
    ])
  );
  db.collectionMocks["electionResultSnapshots"]!.findOne.mockResolvedValue(null);
  db.collectionMocks["electionResultSnapshots"]!.find.mockReturnValue(cursor([]));

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getCachedGameStateCore, getGameStateCore } = await import("@/lib/gameState");
  vi.mocked(getCachedGameStateCore).mockResolvedValue({ currentTurn: 5 } as never);
  vi.mocked(getGameStateCore).mockResolvedValue({ currentTurn: 5 } as never);
  const { getAuthUser } = await import("@/lib/auth");
  vi.mocked(getAuthUser).mockResolvedValue(null);
  const { getCharacterByUserId, bulkFetchCharacterNames } =
    await import("@/lib/db/characterLookup");
  vi.mocked(getCharacterByUserId).mockResolvedValue({
    _id: characterId,
    name: "Forecaster",
  } as never);
  vi.mocked(bulkFetchCharacterNames).mockResolvedValue(new Map() as never);
});

describe("GET /api/elections/[id]/forecast", () => {
  it("returns the candidates and an unlocked state", async () => {
    const { GET } = await import("./route");
    const response = await GET(request(), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      locked: false,
      entries: 0,
      candidates: [
        { name: "Alice", party: "D" },
        { name: "Bob", party: "R" },
      ],
    });
  });
});

describe("POST /api/elections/[id]/forecast", () => {
  it("stores a normalised forecast and scores the full field", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
    const { POST } = await import("./route");
    const response = await POST(
      request({ probabilities: { [aliceId.toHexString()]: 0.7, [bobId.toHexString()]: 0.3 } }),
      params
    );
    expect(response.status).toBe(200);
    const update = db.collectionMocks["elections"]!.updateOne.mock.calls[0];
    expect(update[1].$set[`forecastLeague.${characterId.toHexString()}`]).toMatchObject({
      probabilities: {
        [aliceId.toHexString()]: 0.7,
        [bobId.toHexString()]: 0.3,
      },
      submittedAtTurn: 5,
    });
  });

  it("rejects a forecast once the race closes", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
    const { getCachedGameStateCore, getGameStateCore } = await import("@/lib/gameState");
    vi.mocked(getCachedGameStateCore).mockResolvedValue({ currentTurn: 10 } as never);
    vi.mocked(getGameStateCore).mockResolvedValue({ currentTurn: 10 } as never);
    const { POST } = await import("./route");
    const response = await POST(
      request({ probabilities: { [aliceId.toHexString()]: 0.7, [bobId.toHexString()]: 0.3 } }),
      params
    );
    expect(response.status).toBe(409);
    expect(db.collectionMocks["elections"]!.updateOne).not.toHaveBeenCalled();
  });
});
