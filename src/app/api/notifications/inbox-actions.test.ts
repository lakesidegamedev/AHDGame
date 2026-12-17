import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { ObjectId } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/notifications/notificationBundle", () => ({
  getNotificationBundleUserIds: vi.fn((user: { _id: ObjectId }) => [user._id]),
  resolveAccountFilter: vi.fn((param: string | null, ids: ObjectId[]) => ({
    ok: true,
    userIds: ids,
  })),
  resolveCharacterProfileFilter: vi.fn(() => ({ ok: true, characterId: null })),
}));

const testUserId = new ObjectId();
const notificationId = new ObjectId();

let db: MockDb;

beforeEach(async () => {
  vi.resetModules();
  db = createMockDb();
  db.collection("notifications");
  db.collection("users");
  db.collection("characters");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);

  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: testUserId.toString() },
  } as never);

  // Default user fixture for PATCH (loadBundleContext skipped in PATCH — user lookup done inline)
  db.collectionMocks.users!.findOne.mockResolvedValue({
    _id: testUserId,
    notificationBundleUserIds: [],
  });
});

describe("PATCH /api/notifications — archive action", () => {
  it("calls updateOne with $set archivedAt when action is archive", async () => {
    const { PATCH } = await import("./route");

    const request = new Request("http://localhost/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: notificationId.toString(), action: "archive" }),
    });

    const res = await PATCH(request);
    expect(res.status).toBe(200);

    const updateOneMock = db.collectionMocks.notifications!.updateOne;
    expect(updateOneMock).toHaveBeenCalledOnce();
    const [, update] = updateOneMock.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(update).toHaveProperty("$set.archivedAt");
    expect(update.$set).toMatchObject({ read: true });
    const archivedAt = (update.$set as Record<string, unknown>).archivedAt;
    expect(archivedAt).toBeInstanceOf(Date);
  });
});

describe("PATCH /api/notifications — snooze action", () => {
  it("calls updateOne with $set snoozedUntil ~1h ahead when snoozeMinutes:60", async () => {
    const before = Date.now();
    const { PATCH } = await import("./route");

    const request = new Request("http://localhost/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: notificationId.toString(), action: "snooze", snoozeMinutes: 60 }),
    });

    const res = await PATCH(request);
    expect(res.status).toBe(200);

    const updateOneMock = db.collectionMocks.notifications!.updateOne;
    expect(updateOneMock).toHaveBeenCalledOnce();
    const [, update] = updateOneMock.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(update).toHaveProperty("$set.snoozedUntil");
    const snoozedUntil = (update.$set as Record<string, unknown>).snoozedUntil as Date;
    expect(snoozedUntil).toBeInstanceOf(Date);
    const diffMs = snoozedUntil.getTime() - before;
    // Should be ~60 minutes ahead (within 5 second tolerance)
    expect(diffMs).toBeGreaterThanOrEqual(60 * 60 * 1000 - 5000);
    expect(diffMs).toBeLessThanOrEqual(60 * 60 * 1000 + 5000);
  });
});

describe("GET /api/notifications — archive/snooze filtering", () => {
  function makeAggregateResult(notifications: unknown[]) {
    return [{ notifications, total: [{ count: notifications.length }] }];
  }

  beforeEach(async () => {
    // loadBundleContext: users.findOne + users.find (for labelDocs) + characters.find
    const labelCursor = {
      project: vi.fn().mockReturnThis(),
      toArray: vi
        .fn()
        .mockResolvedValue([{ _id: testUserId, username: "tester", displayName: "Tester" }]),
    };
    const charCursor = {
      find: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([]),
    };
    // users.findOne for the bundle user
    db.collectionMocks.users!.findOne.mockResolvedValue({
      _id: testUserId,
      notificationBundleUserIds: [],
      username: "tester",
      displayName: "Tester",
    });
    // users.find for label resolution
    db.collectionMocks.users!.find.mockReturnValue(labelCursor);
    // characters.find for profile scope
    db.collectionMocks.characters!.find.mockReturnValue(charCursor);
  });

  function makeAggregateMock(onFacetQuery: (q: Record<string, unknown>) => void) {
    // The GET handler runs 3 aggregate calls in parallel:
    //   1. unreadByUserAgg — has $group stage
    //   2. unreadByCharacterAgg — has $group stage
    //   3. listResult (facet) — has $facet stage; this one has the query we care about
    return vi.fn().mockImplementation((pipeline: unknown[]) => {
      const stages = pipeline as Array<Record<string, unknown>>;
      const hasFacet = stages.some((s) => s.$facet);
      if (hasFacet) {
        const matchStage = stages.find((s) => s.$match);
        if (matchStage) onFacetQuery(matchStage.$match as Record<string, unknown>);
        return { toArray: vi.fn().mockResolvedValue(makeAggregateResult([])) };
      }
      // unread aggregates — return empty arrays (no $group rows to iterate)
      return { toArray: vi.fn().mockResolvedValue([]) };
    });
  }

  it("GET without include=archived omits archived notifications (archivedAt: {$exists: false} in query)", async () => {
    let capturedQuery: Record<string, unknown> | null = null;
    db.collectionMocks.notifications!.aggregate = makeAggregateMock((q) => {
      capturedQuery = q;
    });
    db.collectionMocks.notifications!.countDocuments.mockResolvedValue(0);

    const { GET } = await import("./route");
    const request = new Request("http://localhost/api/notifications");
    const res = await GET(request);
    expect(res.status).toBe(200);

    expect(capturedQuery).not.toBeNull();
    expect(capturedQuery!.archivedAt).toEqual({ $exists: false });
  });

  it("GET with ?include=archived does NOT add archivedAt exists filter", async () => {
    let capturedQuery: Record<string, unknown> | null = null;
    db.collectionMocks.notifications!.aggregate = makeAggregateMock((q) => {
      capturedQuery = q;
    });
    db.collectionMocks.notifications!.countDocuments.mockResolvedValue(0);

    const { GET } = await import("./route");
    const request = new Request("http://localhost/api/notifications?include=archived");
    const res = await GET(request);
    expect(res.status).toBe(200);

    expect(capturedQuery).not.toBeNull();
    expect(capturedQuery!.archivedAt).toBeUndefined();
  });

  it("GET without include=snoozed adds $and snoozedUntil filter", async () => {
    let capturedQuery: Record<string, unknown> | null = null;
    db.collectionMocks.notifications!.aggregate = makeAggregateMock((q) => {
      capturedQuery = q;
    });
    db.collectionMocks.notifications!.countDocuments.mockResolvedValue(0);

    const { GET } = await import("./route");
    const request = new Request("http://localhost/api/notifications");
    const res = await GET(request);
    expect(res.status).toBe(200);

    expect(capturedQuery).not.toBeNull();
    const andClauses = capturedQuery!.$and as Array<Record<string, unknown>>;
    expect(Array.isArray(andClauses)).toBe(true);
    const snoozeClause = andClauses.find((c) => c.$or !== undefined);
    expect(snoozeClause).toBeDefined();
  });
});

describe("GET notification preferences", () => {
  it("applies muted types to inbox results and every unread count", async () => {
    db.collectionMocks.users!.findOne.mockResolvedValue({
      _id: testUserId,
      notificationPreferences: { mutedTypes: ["crisis"] },
    });
    db.collectionMocks.notifications!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks.notifications!.countDocuments.mockResolvedValue(0);
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/notifications?type=crisis"));
    expect(response.status).toBe(200);
    const matches = db.collectionMocks.notifications!.aggregate.mock.calls.map(
      ([pipeline]) => pipeline[0].$match
    );
    expect(matches).toHaveLength(3);
    for (const match of matches) expect(match.type.$nin).toEqual(["crisis"]);
    expect(matches[2].type.$eq).toBe("crisis");
    // The scoped unread badge is now counted inside the same $facet pass as the
    // list and total, so it must carry the same muted-type filter rather than
    // running its own countDocuments over the whole notification history.
    const facetPipeline = db.collectionMocks.notifications!.aggregate.mock.calls.find(
      ([pipeline]) => pipeline.some((stage: Record<string, unknown>) => stage.$facet)
    )![0] as Array<Record<string, unknown>>;
    const facet = facetPipeline.find((stage) => stage.$facet)!.$facet as Record<
      string,
      Array<Record<string, unknown>>
    >;
    expect(Object.keys(facet).sort()).toEqual(["notifications", "total", "unread"]);
    // `unread` counts the same filtered set with `read: false`, so it only needs
    // the read predicate: the muted-type filter is the facet's outer `$match`.
    const unreadMatch = facet.unread.find((stage) => stage.$match)!.$match as Record<
      string,
      unknown
    >;
    expect(unreadMatch).toEqual({ read: false });
    expect(db.collectionMocks.notifications!.countDocuments).not.toHaveBeenCalled();
  });
});

describe("GET notification pagination", () => {
  it.each([
    ["offset=-1"],
    ["offset=1.5"],
    ["offset=5abc"],
    ["offset=0x10"],
    ["offset=1e2"],
    ["offset=9007199254740992"],
    ["limit="],
    ["limit=0"],
    ["limit=-1"],
    ["limit=10junk"],
    ["limit=2.5"],
  ])("rejects malformed or out-of-range pagination (%s) before querying Mongo", async (query) => {
    const { GET } = await import("./route");
    db.collection.mockClear();
    const response = await GET(new Request(`http://localhost/api/notifications?${query}`));

    expect(response.status).toBe(400);
    expect(db.collection).not.toHaveBeenCalled();
  });

  it.each([
    ["", 0, 50],
    ["offset=7&limit=2", 7, 2],
    ["offset=10&limit=101", 10, 100],
  ])("passes bounded pagination to the facet (%s)", async (query, offset, limit) => {
    const { GET } = await import("./route");
    const response = await GET(new Request(`http://localhost/api/notifications?${query}`));

    expect(response.status).toBe(200);
    expect(db.collectionMocks.notifications!.aggregate).toHaveBeenCalledWith([
      expect.objectContaining({ $match: expect.any(Object) }),
      {
        $facet: expect.objectContaining({
          notifications: [
            { $sort: { createdAt: -1, _id: -1 } },
            { $skip: offset },
            { $limit: limit },
          ],
        }),
      },
    ]);
  });
});

describe("PATCH /api/notifications — bulk ids", () => {
  const patch = async (body: unknown) => {
    const { PATCH } = await import("./route");
    return PATCH(
      new Request("http://localhost/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  };

  it("marks the listed notifications read in one updateMany scoped to the caller", async () => {
    const a = new ObjectId();
    const b = new ObjectId();
    const res = await patch({ ids: [a.toString(), b.toString()] });
    expect(res.status).toBe(200);

    const { updateMany, updateOne } = db.collectionMocks.notifications!;
    expect(updateOne).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledOnce();
    const [filter, update] = updateMany.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(filter).toEqual({ _id: { $in: [a, b] }, userId: { $in: [testUserId] } });
    expect(update).toEqual({ $set: { read: true } });
  });

  it("rejects bulk ids combined with a non-read action", async () => {
    const res = await patch({ ids: [notificationId.toString()], action: "archive" });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.notifications!.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an empty or oversized id list", async () => {
    expect((await patch({ ids: [] })).status).toBe(400);
    const tooMany = Array.from({ length: 101 }, () => new ObjectId().toString());
    expect((await patch({ ids: tooMany })).status).toBe(400);
    expect(db.collectionMocks.notifications!.updateMany).not.toHaveBeenCalled();
  });

  it("counts a bulk request once against the rate limit", async () => {
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    const ids = Array.from({ length: 50 }, () => new ObjectId().toString());
    await patch({ ids });
    expect(vi.mocked(checkRateLimit)).toHaveBeenCalledTimes(1);
  });
});
