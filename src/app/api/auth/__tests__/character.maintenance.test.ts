// Collection-spy route fixtures isolate admission and session transport.
vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (db: unknown, work: (db: unknown) => unknown) => work(db),
}));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: unknown, work: (db: unknown) => unknown) => work(db),
  fenceEconomicTurn: async () => null,
}));
vi.mock("@/lib/turn/withTurnValueSettlement", async (original) => ({
  ...(await original<typeof import("@/lib/turn/withTurnValueSettlement")>()),
  withTurnValueSettlement: (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));
/**
 * Maintenance gating for character creation.
 *
 * `src/proxy.ts` returns early for `/api/*`, so the proxy's maintenance
 * redirect never covers this route. These tests pin the route-level guard:
 * non-admins are blocked while `gameConfig.maintenanceMode` is set, admins
 * still get through so they can verify a freshly-reset world.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

// Territory admission has dedicated unit, route and real-Mongo coverage.
// These focused fixtures exercise creation/accounting, not Mongo writer claims.
vi.mock("@/lib/parties/territoryMutation", () => ({
  withPartyTerritoryMutation: vi.fn(async (_db, _parties, work) => work()),
}));

// Membership validation is exercised with the real frontier in character.partyFrontier.test.ts.
vi.mock("@/lib/db/partyLookup", () => ({
  findPartyBySequentialId: vi.fn(async (_db, id, countryId) => ({
    sequentialId: Number(id),
    countryId,
    name: "Synthetic Party",
  })),
}));
vi.mock("@/lib/parties/partyFrontier", () => ({
  canCharacterJoinParty: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
}));

vi.mock("jose", () => ({
  jwtVerify: vi.fn(),
}));

vi.mock("@/lib/achievements", () => ({
  awardAchievement: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn().mockResolvedValue({ currentTurn: 42, effectiveNow: new Date() }),
}));

const mockUserId = new ObjectId().toString();

const BASE_GAME_CONFIG = {
  _id: "default",
  startingFunds: 50000,
  startingActions: 3,
  startingPoliticalInfluence: 0,
  startingFavorability: 50,
  startingInfamy: 0,
  startingDonorBaseLevel: 1,
};

/** Build a mock db whose gameConfig/user reflect the scenario under test. */
function buildMockDb(options: {
  maintenanceMode: boolean | "off" | "partial" | "full";
  isAdmin: boolean;
}) {
  const charactersInsertOne = vi.fn().mockResolvedValue({
    insertedId: new ObjectId(),
    acknowledged: true,
  });

  const db = {
    collection: vi.fn().mockImplementation((name: string) => {
      if (name === "exchangeRates") return { find: () => ({ toArray: async () => [] }) };
      if (name === "states") {
        return {
          // `loadUsPoliticalStateIds` reads admitted states with find().
          // Empty is faithful for these fixtures: the home states they use
          // carry house seats for the preset, so admission is not what gates
          // them.
          find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
          findOne: vi.fn().mockResolvedValue({
            _id: "CA",
            name: "California",
            countryId: "US",
          }),
        };
      }
      if (name === "characters") {
        return {
          countDocuments: vi.fn().mockResolvedValue(0),
          findOne: vi.fn().mockResolvedValue(null),
          insertOne: charactersInsertOne,
          updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
        };
      }
      if (name === "gameConfig") {
        return {
          findOne: vi
            .fn()
            .mockResolvedValue({ ...BASE_GAME_CONFIG, maintenanceMode: options.maintenanceMode }),
        };
      }
      if (name === "users") {
        return {
          findOne: vi.fn().mockResolvedValue({
            _id: new ObjectId(mockUserId),
            username: "testuser",
            hasCompletedSetup: false,
            isAdmin: options.isAdmin,
          }),
          updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
        };
      }
      if (name === "adminLogs") {
        return { updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }) };
      }
      if (name === "counters") {
        return { findOneAndUpdate: vi.fn().mockResolvedValue({ seq: 1 }) };
      }
      return {
        findOne: vi.fn().mockResolvedValue(null),
        insertOne: vi.fn().mockResolvedValue({ acknowledged: true }),
        updateOne: vi.fn().mockResolvedValue({ modifiedCount: 0 }),
      };
    }),
  };

  return { db, charactersInsertOne };
}

function creationRequest(): Request {
  return new Request("http://localhost/api/auth/character", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "John Smith",
      homeState: "CA",
      countryId: "US",
      party: "1",
      policies: { economic: -2, social: -1 },
      demographics: {
        race: "white",
        gender: "male",
        education: "college",
        wealth: "middle",
      },
    }),
  });
}

describe("POST /api/auth/character - maintenance gating", () => {
  beforeEach(async () => {
    vi.clearAllMocks();

    const { cookies } = await import("next/headers");
    vi.mocked(cookies).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: "mock-token" }),
      set: vi.fn(),
    } as never);

    const { jwtVerify } = await import("jose");
    vi.mocked(jwtVerify).mockResolvedValue({
      payload: {
        userId: mockUserId,
        email: "test@example.com",
        username: "testuser",
        role: "player",
        isAdmin: false,
        iat: Math.floor(Date.now() / 1000),
      },
    } as never);
  });

  it("blocks a non-admin with 503 and writes nothing while maintenance is on", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { db, charactersInsertOne } = buildMockDb({ maintenanceMode: true, isAdmin: false });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { POST } = await import("../character/route");
    const res = await POST(creationRequest());

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error).toMatch(/maintenance/i);
    // The guard must short-circuit before the character is persisted.
    expect(charactersInsertOne).not.toHaveBeenCalled();
  }, 15_000);

  it("still lets an admin create a character while maintenance is on", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { db, charactersInsertOne } = buildMockDb({ maintenanceMode: true, isAdmin: true });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { POST } = await import("../character/route");
    const res = await POST(creationRequest());

    expect(res.status).toBe(201);
    expect(charactersInsertOne).toHaveBeenCalled();
  }, 15_000);

  it("lets a non-admin create a character when maintenance is off", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { db, charactersInsertOne } = buildMockDb({ maintenanceMode: false, isAdmin: false });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { POST } = await import("../character/route");
    const res = await POST(creationRequest());

    expect(res.status).toBe(201);
    expect(charactersInsertOne).toHaveBeenCalled();
  }, 15_000);

  it("blocks a non-admin with 503 while maintenance mode is 'partial' (not just legacy true)", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { db, charactersInsertOne } = buildMockDb({ maintenanceMode: "partial", isAdmin: false });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { POST } = await import("../character/route");
    const res = await POST(creationRequest());

    expect(res.status).toBe(503);
    expect(charactersInsertOne).not.toHaveBeenCalled();
  }, 15_000);

  it("lets a non-admin create a character when maintenance mode is 'off' (tri-state string)", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { db, charactersInsertOne } = buildMockDb({ maintenanceMode: "off", isAdmin: false });
    vi.mocked(getDb).mockResolvedValue(db as never);

    const { POST } = await import("../character/route");
    const res = await POST(creationRequest());

    expect(res.status).toBe(201);
    expect(charactersInsertOne).toHaveBeenCalled();
  }, 15_000);
  it("lets a non-admin local player create a character with inherited full maintenance", async () => {
    vi.stubEnv("SINGLEPLAYER", "1");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27099/test");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "http://127.0.0.1:3111");
    const { getDb } = await import("@/lib/mongodb");
    const { db, charactersInsertOne } = buildMockDb({ maintenanceMode: "full", isAdmin: false });
    vi.mocked(getDb).mockResolvedValue(db as never);
    const { POST } = await import("../character/route");
    const response = await POST(creationRequest());
    expect(response.status).toBe(201);
    expect(charactersInsertOne).toHaveBeenCalledOnce();
  });
});
