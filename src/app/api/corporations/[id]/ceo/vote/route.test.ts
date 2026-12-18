import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn(), getAuthUserWithCharacter: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(),
  requireAuthWithCharacter: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(
    (retryAfter?: number) =>
      new Response(JSON.stringify({ error: "Too many requests" }), {
        status: 429,
        headers: { "Retry-After": String(retryAfter ?? 60) },
      })
  ),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
}));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(),
}));
vi.mock("@/lib/db/characterLookup", () => ({
  bulkFetchCharacterNames: vi.fn(),
}));
vi.mock("@/lib/bonds/ceoBondConflict", () => ({
  holdsAnyBondsInCorp: vi.fn().mockResolvedValue({ holds: false, units: 0 }),
}));
vi.mock("@/lib/turn/currentTurn", () => ({
  getCurrentTurn: vi.fn().mockResolvedValue(20),
}));

const okRateLimit = {
  ok: true as const,
  limit: 100,
  remaining: 99,
  resetAt: Date.now() + 60_000,
};

let db: MockDb;
const corpId = new ObjectId();
const actorId = new ObjectId();
const userId = new ObjectId().toString();

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("characters");
  db.collection("corporations");
  db.collection("corporationCeoVotes");
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { holdsAnyBondsInCorp } = await import("@/lib/bonds/ceoBondConflict");
  vi.mocked(holdsAnyBondsInCorp).mockResolvedValue({ holds: false, units: 0 });
  const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
  vi.mocked(getCurrentTurn).mockResolvedValue(20);
  const { bulkFetchCharacterNames } = await import("@/lib/db/characterLookup");
  vi.mocked(bulkFetchCharacterNames).mockResolvedValue(new Map());
  const { createNotification } = await import("@/lib/notifications");
  vi.mocked(createNotification).mockResolvedValue(undefined as never);
});

function makeCharacterAuth(charId: ObjectId) {
  return {
    ok: true,
    user: {
      userId,
      hasCharacter: true,
      character: { _id: charId, userId: new ObjectId(userId) },
    },
  };
}

function baseCorporation(overrides: Record<string, unknown> = {}) {
  return {
    _id: corpId,
    name: "Test Corp",
    countryId: "US",
    headquartersState: "US_CA",
    boardOfDirectors: [
      {
        seat: 0,
        directorCharacterId: actorId,
        directorName: "Director",
        termStartTurn: 0,
        termEndTurn: 100,
      },
    ],
    shareholders: [],
    ceoId: undefined,
    ceoVacant: false,
    pendingCeoCharacterId: null,
    ...overrides,
  };
}

async function primePost(actor = actorId) {
  const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireAuthWithCharacter).mockResolvedValue(makeCharacterAuth(actor) as never);
  const { checkRateLimit } = await import("@/lib/api/rateLimit");
  vi.mocked(checkRateLimit).mockReturnValue(okRateLimit);
}

async function resolveCorp(overrides: Record<string, unknown> = {}) {
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: baseCorporation(overrides),
  } as never);
}

async function primeGetUser(charId: ObjectId | null) {
  const { getAuthUserWithCharacter } = await import("@/lib/auth");
  vi.mocked(getAuthUserWithCharacter).mockResolvedValue(
    (charId ? { hasCharacter: true, character: { _id: charId } } : null) as never
  );
}

function voteDoc(voterId: ObjectId, candidateId: ObjectId, extra: Record<string, unknown> = {}) {
  return {
    _id: new ObjectId(),
    corporationId: corpId,
    voterCharacterId: voterId,
    candidateCharacterId: candidateId,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

async function postVote(candidateId: ObjectId) {
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/api/corporations/abc/ceo/vote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateCharacterId: candidateId.toString() }),
    }),
    { params: Promise.resolve({ id: "abc" }) }
  );
}

async function getVotes() {
  const { GET } = await import("./route");
  return GET(new Request("http://localhost/api/corporations/abc/ceo/vote"), {
    params: Promise.resolve({ id: "abc" }),
  });
}

async function deleteVote() {
  const { DELETE } = await import("./route");
  return DELETE(new Request("http://localhost/api/corporations/abc/ceo/vote"), {
    params: Promise.resolve({ id: "abc" }),
  });
}

describe("POST /api/corporations/[id]/ceo/vote", () => {
  it("returns 401 when not authenticated", async () => {
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    } as never);
    const res = await postVote(new ObjectId());
    expect(res.status).toBe(401);
  });

  it("returns 429 when rate limited", async () => {
    await primePost();
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: false,
      retryAfter: 45,
      limit: 100,
      remaining: 0,
      resetAt: Date.now() + 45_000,
    });
    const res = await postVote(new ObjectId());
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("45");
  });

  it("returns 401 when user has no character", async () => {
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "Authentication with character required" }), {
        status: 401,
      }),
    } as never);
    const res = await postVote(new ObjectId());
    expect(res.status).toBe(401);
  });

  it("returns 403 when the voter is not a board director", async () => {
    await primePost();
    await resolveCorp({
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: new ObjectId(),
          directorName: "Other",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
    });
    const res = await postVote(new ObjectId());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("Only board directors");
  });

  it("returns 404 when candidate character is not found", async () => {
    await primePost();
    await resolveCorp();
    db.collectionMocks.characters.findOne.mockResolvedValue(null);
    const res = await postVote(new ObjectId());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("Candidate character not found");
  });

  it("returns 403 when candidate is not in the HQ state", async () => {
    await primePost();
    await resolveCorp();
    const candidateId = new ObjectId();
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_TX",
      countryId: "US",
    });
    const res = await postVote(candidateId);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("HQ state");
  });

  it("returns 403 when candidate home state matches but country differs", async () => {
    await primePost();
    await resolveCorp();
    const candidateId = new ObjectId();
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "UK",
    });
    const res = await postVote(candidateId);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("home country");
  });

  it("blocks an ousted CEO for the remaining 48-turn cooldown", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp({ ceoOusterCooldowns: { [candidateId.toString()]: 50 } });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
    });
    const res = await postVote(candidateId);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("30 more turns");
    expect(db.collectionMocks.corporationCeoVotes.updateOne).not.toHaveBeenCalled();
  });

  it("lets the sole owner reclaim a vacant private-company CEO seat from outside the HQ", async () => {
    await primePost();
    const candidateId = actorId;
    await resolveCorp({
      isPrivate: true,
      ceoVacant: true,
      totalShares: 100,
      shareholders: [{ characterId: actorId, shares: 100 }],
    });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_TX",
      countryId: "US",
      userId: new ObjectId(),
      name: "Owner",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({
      modifiedCount: 1,
      upsertedCount: 1,
    });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporationCeoVotes.updateOne).toHaveBeenCalled();
  });

  it("casts one equal director vote and offers the seat to the leader", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp({
      ceoVoteOpenedTurn: 14,
      shareholders: [{ characterId: actorId, shares: 1_000_000 }],
    });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({
      modifiedCount: 1,
      upsertedCount: 1,
    });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const { createNotification } = await import("@/lib/notifications");
    const res = await postVote(candidateId);
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.totalVotes).toBe(1);
    const update = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: { pendingCeoCharacterId?: ObjectId };
    };
    expect(update.$set?.pendingCeoCharacterId?.toString()).toBe(candidateId.toString());
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ceo_vote_offer" })
    );
  });

  it("re-offers after the board votes again once a candidate has declined", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp({
      ceoVoteOpenedTurn: 14,
      ceoDeclinedCandidateId: candidateId,
      pendingCeoCharacterId: null,
    });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({
      modifiedCount: 1,
      upsertedCount: 1,
    });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const res = await postVote(candidateId);
    expect(res.status).toBe(200);
    const update = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: { pendingCeoCharacterId?: ObjectId };
      $unset?: Record<string, string>;
    };
    expect(update.$set?.pendingCeoCharacterId?.toString()).toBe(candidateId.toString());
    expect(update.$unset?.ceoDeclinedCandidateId).toBe("");
  });

  it("starts the six-turn window on the first vote and waits to offer the seat when not every director has voted", async () => {
    await primePost();
    const candidateId = new ObjectId();
    const directorTwo = new ObjectId();
    const directorThree = new ObjectId();
    const threeDirectors = [
      { seat: 0, directorCharacterId: actorId, directorName: "One" },
      { seat: 1, directorCharacterId: directorTwo, directorName: "Two" },
      { seat: 2, directorCharacterId: directorThree, directorName: "Three" },
    ];
    await resolveCorp({ boardOfDirectors: threeDirectors });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const { createNotification } = await import("@/lib/notifications");
    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");

    let res = await postVote(candidateId);
    expect(res.status).toBe(200);
    const firstUpdate = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(firstUpdate.$set?.ceoVoteOpenedTurn).toBe(20);
    expect(firstUpdate.$set?.pendingCeoCharacterId).toBeUndefined();
    expect(createNotification).not.toHaveBeenCalled();

    await resolveCorp({ ceoVoteOpenedTurn: 20, boardOfDirectors: threeDirectors });
    vi.mocked(getCurrentTurn).mockResolvedValue(25);
    db.collectionMocks.corporations.updateOne.mockClear();
    res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();

    vi.mocked(getCurrentTurn).mockResolvedValue(26);
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId), voteDoc(directorTwo, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    res = await postVote(candidateId);
    expect(res.status).toBe(200);
    const laterUpdate = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: { pendingCeoCharacterId?: ObjectId };
    };
    expect(laterUpdate.$set?.pendingCeoCharacterId?.toString()).toBe(candidateId.toString());
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ceo_vote_offer" })
    );
  });

  it("offers the CEO seat on the next turn when the sole seated director has voted", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp();
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const { createNotification } = await import("@/lib/notifications");
    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");

    let res = await postVote(candidateId);
    expect(res.status).toBe(200);
    const firstUpdate = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: Record<string, unknown>;
    };
    expect(firstUpdate.$set?.ceoVoteOpenedTurn).toBe(20);
    expect(firstUpdate.$set?.pendingCeoCharacterId).toBeUndefined();
    expect(createNotification).not.toHaveBeenCalled();

    await resolveCorp({ ceoVoteOpenedTurn: 20 });
    vi.mocked(getCurrentTurn).mockResolvedValue(21);
    db.collectionMocks.corporations.updateOne.mockClear();
    res = await postVote(candidateId);
    expect(res.status).toBe(200);
    const nextUpdate = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: { pendingCeoCharacterId?: ObjectId };
    };
    expect(nextUpdate.$set?.pendingCeoCharacterId?.toString()).toBe(candidateId.toString());
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ceo_vote_offer" })
    );
  });

  it("requires a majority of sitting directors before offering the CEO seat", async () => {
    await primePost();
    const candidateId = new ObjectId();
    const directorTwo = new ObjectId();
    const directorThree = new ObjectId();
    await resolveCorp({
      ceoVoteOpenedTurn: 14,
      boardOfDirectors: [
        { seat: 0, directorCharacterId: actorId, directorName: "One" },
        { seat: 1, directorCharacterId: directorTwo, directorName: "Two" },
        { seat: 2, directorCharacterId: directorThree, directorName: "Three" },
      ],
    });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    const { createNotification } = await import("@/lib/notifications");
    let res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();

    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId), voteDoc(directorTwo, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    res = await postVote(candidateId);
    expect(res.status).toBe(200);
    const update = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $set?: { pendingCeoCharacterId?: ObjectId };
    };
    expect(update.$set?.pendingCeoCharacterId?.toString()).toBe(candidateId.toString());
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ceo_vote_offer" })
    );
  });

  it("lets directors vote for the sitting CEO even outside the HQ state", async () => {
    await primePost();
    const ceoId = new ObjectId();
    await resolveCorp({ ceoId, ceoVacant: false });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: ceoId,
      homeState: "US_TX",
      countryId: "US",
      userId: new ObjectId(),
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, ceoId)],
    });
    const res = await postVote(ceoId);
    expect(res.status).toBe(200);
  });

  it("clears a stale pending offer when the sitting CEO leads the tally", async () => {
    await primePost();
    const ceoId = new ObjectId();
    await resolveCorp({
      ceoId,
      ceoVacant: false,
      pendingCeoCharacterId: new ObjectId(),
    });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: ceoId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, ceoId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const { createNotification } = await import("@/lib/notifications");
    const res = await postVote(ceoId);
    expect(res.status).toBe(200);
    expect(createNotification).not.toHaveBeenCalled();
    const update = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $unset?: Record<string, string>;
    };
    expect(update.$unset).toEqual({ pendingCeoCharacterId: "" });
  });

  it("does not nominate a leading candidate who holds the corp's bonds", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp({ ceoVoteOpenedTurn: 14 });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const { holdsAnyBondsInCorp } = await import("@/lib/bonds/ceoBondConflict");
    vi.mocked(holdsAnyBondsInCorp).mockResolvedValue({ holds: true, units: 500 });
    const { createNotification } = await import("@/lib/notifications");
    const res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
  });

  it("does not notify when the candidate is already CEO", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp({ ceoId: candidateId, ceoVacant: false, ceoVoteOpenedTurn: 14 });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const { createNotification } = await import("@/lib/notifications");
    const res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporations.updateOne).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
  });

  it("retries director vote writes after a duplicate vote-row race", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp();
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
      name: "Candidate",
    });
    db.collectionMocks.corporationCeoVotes.updateOne
      .mockRejectedValueOnce(
        Object.assign(new Error("E11000 duplicate key error"), {
          code: 11000,
          keyPattern: { corporationId: 1, voterCharacterId: 1 },
        })
      )
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporationCeoVotes.updateOne).toHaveBeenCalledTimes(2);
    expect(db.collectionMocks.corporationCeoVotes.updateOne.mock.calls[1]?.[2]).toBeUndefined();
  });
});

describe("GET /api/corporations/[id]/ceo/vote", () => {
  it("counts one equal vote per director and ignores legacy corporate votes", async () => {
    const directorTwo = new ObjectId();
    const candidateId = new ObjectId();
    const otherCandidate = new ObjectId();
    await primeGetUser(actorId);
    await resolveCorp({
      shareholders: [
        { characterId: actorId, shares: 1_000_000 },
        { characterId: directorTwo, shares: 1 },
      ],
      boardOfDirectors: [
        { seat: 0, directorCharacterId: actorId, directorName: "Large Holder" },
        { seat: 1, directorCharacterId: directorTwo, directorName: "Small Holder" },
      ],
      pendingCeoCharacterId: candidateId,
    });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [
        voteDoc(actorId, candidateId),
        voteDoc(directorTwo, candidateId),
        voteDoc(new ObjectId(), otherCandidate, { voterCorporationId: new ObjectId() }),
      ],
    });
    const { bulkFetchCharacterNames } = await import("@/lib/db/characterLookup");
    vi.mocked(bulkFetchCharacterNames).mockResolvedValue(
      new Map([[candidateId.toString(), { name: "Candidate", sequentialId: 5 }]])
    );
    const res = await getVotes();
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.tallies).toEqual([
      expect.objectContaining({
        characterId: candidateId.toString(),
        name: "Candidate",
        votes: 2,
      }),
    ]);
    expect(data.myVote).toBe(candidateId.toString());
    expect(data.totalVotes).toBe(2);
    expect(data.totalVoters).toBe(2);
    expect(data.pendingCeoCharacterId).toBe(candidateId.toString());
  });

  it("returns empty tallies and interim eligibility when no votes exist", async () => {
    await primeGetUser(null);
    await resolveCorp({ headquartersState: "US_TX", ceoVacant: true });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({ toArray: async () => [] });
    const res = await getVotes();
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.tallies).toEqual([]);
    expect(data.myVote).toBeNull();
    expect(data.totalVotes).toBe(0);
    expect(data.totalVoters).toBe(0);
    expect(data.ceoVacant).toBe(true);
    expect(data.ceoInterim).toBe(false);
    expect(data.canAppointInterim).toBe(true);
  });

  it("dedupes legacy duplicate voter rows in GET tallies", async () => {
    const oldCandidateId = new ObjectId();
    const newCandidateId = new ObjectId();
    await primeGetUser(actorId);
    await resolveCorp({ pendingCeoCharacterId: newCandidateId });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [
        voteDoc(actorId, oldCandidateId, {
          _id: new ObjectId("507f1f77bcf86cd799439041"),
          createdAt: new Date("2026-04-29T20:00:00Z"),
          updatedAt: new Date("2026-04-29T20:00:00Z"),
        }),
        voteDoc(actorId, newCandidateId, {
          _id: new ObjectId("507f1f77bcf86cd799439042"),
          createdAt: new Date("2026-04-29T20:30:00Z"),
          updatedAt: new Date("2026-04-29T21:00:00Z"),
        }),
      ],
    });
    const { bulkFetchCharacterNames } = await import("@/lib/db/characterLookup");
    vi.mocked(bulkFetchCharacterNames).mockResolvedValue(
      new Map([
        [oldCandidateId.toString(), { name: "Candidate A", sequentialId: 1 }],
        [newCandidateId.toString(), { name: "Candidate B", sequentialId: 2 }],
      ])
    );
    const res = await getVotes();
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.tallies).toHaveLength(1);
    expect(data.tallies[0]).toMatchObject({
      characterId: newCandidateId.toString(),
      votes: 1,
    });
    expect(data.myVote).toBe(newCandidateId.toString());
    expect(data.totalVoters).toBe(1);
  });

  it("does not expose myVote to a viewer who is not a director", async () => {
    const candidateId = new ObjectId();
    await primeGetUser(actorId);
    await resolveCorp({
      boardOfDirectors: [{ seat: 0, directorCharacterId: new ObjectId(), directorName: "Other" }],
    });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId)],
    });
    const res = await getVotes();
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.myVote).toBeNull();
    expect(data.totalVotes).toBe(0);
  });
});

describe("DELETE /api/corporations/[id]/ceo/vote", () => {
  it("rejects a non-director", async () => {
    await primePost();
    await resolveCorp({
      boardOfDirectors: [{ seat: 0, directorCharacterId: new ObjectId(), directorName: "Other" }],
    });
    const res = await deleteVote();
    expect(res.status).toBe(403);
    expect(db.collectionMocks.corporationCeoVotes.deleteMany).not.toHaveBeenCalled();
  });

  it("withdraws the director's vote and clears the pending offer behind it", async () => {
    const rivalId = new ObjectId();
    await primePost();
    await resolveCorp({ ceoVacant: true, pendingCeoCharacterId: rivalId });
    db.collectionMocks.corporationCeoVotes.deleteMany.mockResolvedValue({ deletedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const res = await deleteVote();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, totalVotes: 0 });
    expect(db.collectionMocks.corporationCeoVotes.deleteMany).toHaveBeenCalledWith({
      corporationId: corpId,
      voterCharacterId: actorId,
      voterCorporationId: null,
    });
    const update = db.collectionMocks.corporations.updateOne.mock.calls[0]?.[1] as {
      $unset?: Record<string, string>;
    };
    expect(update.$unset).toEqual({
      pendingCeoCharacterId: "",
      ceoVoteOpenedTurn: "",
    });
  });

  it("updates legacy director votes that store a null voter corporation", async () => {
    await primePost();
    const candidateId = new ObjectId();
    await resolveCorp({ ceoVoteOpenedTurn: 14 });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: candidateId,
      homeState: "US_CA",
      countryId: "US",
      userId: new ObjectId(),
    });
    db.collectionMocks.corporationCeoVotes.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.corporationCeoVotes.find.mockReturnValue({
      toArray: async () => [voteDoc(actorId, candidateId, { voterCorporationId: null })],
    });
    db.collectionMocks.corporations.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const res = await postVote(candidateId);
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporationCeoVotes.updateOne.mock.calls[0]?.[0]).toEqual({
      corporationId: corpId,
      voterCharacterId: actorId,
      voterCorporationId: null,
    });
  });

  it("404s when the director has no vote to withdraw", async () => {
    await primePost();
    await resolveCorp({ ceoVacant: true });
    db.collectionMocks.corporationCeoVotes.deleteMany.mockResolvedValue({ deletedCount: 0 });
    const res = await deleteVote();
    expect(res.status).toBe(404);
  });
});
