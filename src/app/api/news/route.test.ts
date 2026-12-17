vi.mock("@/lib/db/sessionDb", async () =>
  (await import("@/lib/test-utils/atomicDomainMock")).atomicDomainMock()
);
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({ fenceEconomicTurn: async () => null }));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { ObjectId } from "mongodb";
import { GET, PATCH, POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn(() => Promise.resolve(false)),
}));
vi.mock("@/lib/achievements/triggers", () => ({
  checkNewsPostAchievements: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/discordWebhooks", () => ({
  sendNewsEvent: vi.fn(() => Promise.resolve(undefined as string | undefined)),
  DISCORD_COLORS: { electionOpen: 1, newsPost: 2 },
}));
vi.mock("@/lib/siteMetadata", () => ({
  getSiteUrl: () => "https://example.com",
}));
vi.mock("@/lib/db/patreonBorders", () => ({
  fetchBordersByUserIds: vi.fn(() => Promise.resolve(new Map())),
}));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTxStrict: vi.fn(),
}));
vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  withScope: vi.fn(
    (fn: (scope: { setTag: () => void; setExtra: () => void; setUser: () => void }) => unknown) =>
      fn({ setTag: vi.fn(), setExtra: vi.fn(), setUser: vi.fn() })
  ),
}));

/** Same id string/ObjectId pair for `requireBasicAuth` and `characters.findOne`. */
const testUserId = new ObjectId();

let db: MockDb;

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("characters");
  db.collection("newsPosts");
  db.collection("users");
  db.collection("newsReactions");
  db.collection("politicalParties");
  db.collection("userSubscriptions");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);

  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: testUserId.toString() },
  } as never);
});

function minimalCharacter(overrides?: Partial<Record<string, unknown>>) {
  return {
    _id: new ObjectId(),
    userId: testUserId,
    name: "Reporter",
    sequentialId: 1,
    countryId: "US",
    actions: 10,
    cashOnHand: 500_000,
    party: "1",
    ...overrides,
  };
}

describe("POST /api/news", () => {
  it.each([false, true])(
    "publishes a party article only for its acting chair (%s)",
    async (allowed) => {
      const character = minimalCharacter();
      const partyId = new ObjectId();
      const postId = new ObjectId();
      db.collectionMocks.characters!.findOne.mockResolvedValue(character);
      db.collectionMocks.newsPosts!.insertOne.mockResolvedValue({ insertedId: postId });
      db.collectionMocks.politicalParties!.findOneAndUpdate.mockResolvedValue(
        allowed ? { _id: partyId, sequentialId: 1, countryId: "US", name: "Example Party" } : null
      );

      const response = await POST(
        new Request("http://localhost/api/news", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "Party news", partyPublisherId: partyId.toHexString() }),
        })
      );
      expect(response.status).toBe(allowed ? 200 : 403);
      expect(db.collectionMocks.politicalParties!.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: partyId,
          countryId: "US",
          sequentialId: 1,
          mergedIntoPartyId: { $exists: false },
          $or: [{ chairId: character._id }, { chairId: null, viceChairId: character._id }],
        },
        { $inc: { newsPublicationRevision: 1 } },
        expect.anything()
      );
      if (allowed) {
        expect(db.collectionMocks.newsPosts!.insertOne).toHaveBeenCalledWith(
          expect.objectContaining({
            authorId: character._id,
            publisher: {
              kind: "party",
              id: partyId.toHexString(),
              sequentialId: 1,
              countryId: "US",
              name: "Example Party",
            },
          })
        );
      } else {
        expect(db.collectionMocks.newsPosts!.insertOne).not.toHaveBeenCalled();
      }
    }
  );

  it("applies free-article cooldown only to top-level posts (excludes replies)", async () => {
    const char = minimalCharacter();
    db.collectionMocks.characters!.findOne.mockResolvedValue(char);
    db.collectionMocks.newsPosts!.findOne.mockResolvedValue(null);

    const res = await POST(
      new Request("http://localhost/api/news", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Headline body", feedType: "article" }),
      })
    );

    expect(res.status).toBe(200);
    expect(db.collectionMocks.newsPosts!.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: char._id,
        parentId: { $exists: false },
        isSystem: { $ne: true },
        $or: [{ feedType: "article" }, { feedType: { $exists: false } }],
      }),
      { sort: { createdAt: -1 } }
    );
  });

  it.each([
    ["article", 6 * 60 * 60 * 1000 - 1, 429],
    ["article", 6 * 60 * 60 * 1000, 200],
    ["advertisement", 30 * 60 * 1000 - 1, 429],
    ["advertisement", 30 * 60 * 1000, 200],
  ])("enforces the %s cooldown at %i ms", async (feedType, elapsed, status) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
      db.collectionMocks.characters!.findOne.mockResolvedValue(minimalCharacter());
      db.collectionMocks.newsPosts!.insertOne.mockResolvedValue({
        acknowledged: true,
        insertedId: new ObjectId(),
      });
      db.collectionMocks.newsPosts!.findOne.mockResolvedValue({
        _id: new ObjectId(),
        createdAt: new Date(Date.now() - elapsed),
      });
      const res = await POST(
        new Request("http://localhost/api/news", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "A post", feedType }),
        })
      );
      expect(res.status).toBe(status);
      expect(db.collectionMocks.newsPosts!.insertOne).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns 429 when a recent top-level article exists", async () => {
    const char = minimalCharacter();
    db.collectionMocks.characters!.findOne.mockResolvedValue(char);
    db.collectionMocks.newsPosts!.findOne.mockResolvedValue({
      _id: new ObjectId(),
      createdAt: new Date(),
    });

    const res = await POST(
      new Request("http://localhost/api/news", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Second post too soon", feedType: "article" }),
      })
    );

    expect(res.status).toBe(429);
    expect(db.collectionMocks.newsPosts!.insertOne).not.toHaveBeenCalled();
  });
});

describe("GET /api/news", () => {
  it("orders visible articles by net reactions with a stable timestamp tie break", async () => {
    const authorId = new ObjectId();
    const res = await GET(
      new Request(`http://localhost/api/news?sort=popular&authorId=${authorId}&offset=20`)
    );

    expect(res.status).toBe(200);
    expect(db.collectionMocks.newsPosts!.aggregate).toHaveBeenCalledWith([
      {
        $match: {
          $and: [
            {
              authorId,
              parentId: { $exists: false },
              isSystem: { $ne: true },
              feedType: { $ne: "advertisement" },
            },
            { $or: [{ moderation: { $exists: false } }, { "moderation.status": "visible" }] },
          ],
        },
      },
      {
        $set: {
          popularity: {
            $subtract: [
              { $ifNull: ["$reactions.agree", 0] },
              { $ifNull: ["$reactions.disagree", 0] },
            ],
          },
        },
      },
      { $sort: { popularity: -1, createdAt: -1, _id: -1 } },
      { $skip: 20 },
      { $limit: 20 },
      { $unset: "popularity" },
    ]);
  });

  it("keeps sponsored posts chronological when an article sort is supplied", async () => {
    const res = await GET(new Request("http://localhost/api/news?feed=advertisement&sort=popular"));
    expect(res.status).toBe(200);
    expect(db.collectionMocks.newsPosts!.aggregate).not.toHaveBeenCalled();
    expect(db.collectionMocks.newsPosts!.find).toHaveBeenCalled();
  });

  it("returns player-authored title and body text without replacement", async () => {
    const postId = new ObjectId();
    const authorId = new ObjectId();
    const postsCursor = {
      sort: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: postId,
          authorId,
          authorName: "Reporter",
          title: "Retail media is stronger than defense right now",
          content:
            "Financial media coverage keeps calling this a retail bounce instead of a defense move.",
          isSystem: false,
          reactions: { agree: 2, disagree: 1 },
          replyCount: 0,
          createdAt: new Date("2026-04-27T12:00:00.000Z"),
        },
      ]),
    };

    db.collectionMocks.newsPosts!.find.mockReturnValue(postsCursor as never);

    const res = await GET(new Request("http://localhost/api/news"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.posts).toHaveLength(1);
    expect(json.posts[0].title).toBe("Retail media is stronger than defense right now");
    expect(json.posts[0].content).toBe(
      "Financial media coverage keeps calling this a retail bounce instead of a defense move."
    );
    expect(db.collectionMocks.newsPosts!.find).toHaveBeenCalledWith({
      $and: [
        {
          parentId: { $exists: false },
          isSystem: { $ne: true },
          feedType: { $ne: "advertisement" },
        },
        {
          $or: [{ moderation: { $exists: false } }, { "moderation.status": "visible" }],
        },
      ],
    });
  });

  it("queries only National Wire Service posts for feed=wire and ignores authorId and popular sort", async () => {
    const authorId = new ObjectId();
    const res = await GET(
      new Request(`http://localhost/api/news?feed=wire&sort=popular&authorId=${authorId}`)
    );

    expect(res.status).toBe(200);
    expect(db.collectionMocks.newsPosts!.aggregate).not.toHaveBeenCalled();
    expect(db.collectionMocks.newsPosts!.find).toHaveBeenCalledWith({
      $and: [
        {
          parentId: { $exists: false },
          isSystem: true,
        },
        {
          $or: [{ moderation: { $exists: false } }, { "moderation.status": "visible" }],
        },
      ],
    });
  });

  it("filters feed=wire by a valid category and ignores unknown categories", async () => {
    const validRes = await GET(
      new Request("http://localhost/api/news?feed=wire&category=executive")
    );
    expect(validRes.status).toBe(200);
    expect(db.collectionMocks.newsPosts!.find).toHaveBeenLastCalledWith({
      $and: [
        {
          parentId: { $exists: false },
          isSystem: true,
          category: "executive",
        },
        {
          $or: [{ moderation: { $exists: false } }, { "moderation.status": "visible" }],
        },
      ],
    });

    const invalidRes = await GET(
      new Request("http://localhost/api/news?feed=wire&category=not-a-category&offset=20")
    );
    expect(invalidRes.status).toBe(200);
    expect(db.collectionMocks.newsPosts!.find).toHaveBeenLastCalledWith({
      $and: [
        {
          parentId: { $exists: false },
          isSystem: true,
        },
        {
          $or: [{ moderation: { $exists: false } }, { "moderation.status": "visible" }],
        },
      ],
    });
  });
});

describe("company byline access", () => {
  it("keeps the private list and roster changes behind sign-in", async () => {
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: false,
      response: Response.json({ error: "Sign in" }, { status: 401 }),
    } as never);
    const result = await GET(new Request("http://localhost/api/news?view=bylines"));
    expect(result.status).toBe(401);
    expect(result.headers.get("Cache-Control")).toContain("no-store");
    expect(
      (await PATCH(new Request("http://localhost/api/news", { method: "PATCH" }))).status
    ).toBe(401);
  });

  it("rejects malformed roster changes before reaching the company", async () => {
    const result = await PATCH(
      new Request("http://localhost/api/news", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "appoint", characterId: "unknown" }),
      })
    );
    expect(result.status).toBe(400);
  });
});
