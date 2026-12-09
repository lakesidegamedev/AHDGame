import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAskToken", () => ({ requireAskToken: vi.fn(() => true) }));
vi.mock("@/lib/api/rateLimit", () => ({
  BOT_READ_LIMITS: { maxRequests: 60, windowMs: 60_000 },
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/notifications", () => ({
  createNotifications: vi.fn(async () => undefined),
}));

function makeRequest(body: unknown) {
  return new Request("https://example.com/api/webhooks/ask-notification", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/webhooks/ask-notification", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("resolves users by userId and discordId, creates notifications, reports unknowns positionally", async () => {
    const webUserId = new ObjectId();
    const discordUserId = new ObjectId();
    const users = db.collection("users");
    users.find
      .mockReturnValueOnce({ toArray: async () => [{ _id: webUserId }] })
      .mockReturnValueOnce({ toArray: async () => [{ _id: discordUserId, discordId: "555" }] });
    const unknownId = new ObjectId();

    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        events: [
          {
            userId: webUserId.toHexString().toUpperCase(),
            kind: "ask_refund",
            title: "Ask credited a question back",
            body: "b1",
            url: "https://ask.lakesidegames.net/",
          },
          { discordId: "555", kind: "ask_watch", title: "Your Ask watch fired", body: "b2" },
          { discordId: "never-linked", kind: "ask_correction", title: "t3", body: "b3" },
          { discordId: "555", kind: "ask_watch", title: "Repeat watch", body: "b4" },
          {
            userId: unknownId.toHexString(),
            discordId: "555",
            kind: "ask_watch",
            title: "Explicit user ID wins",
            body: "b5",
          },
        ],
      })
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.results).toEqual([
      { ok: true },
      { ok: true },
      { error: "unknown_user" },
      { ok: true },
      { error: "unknown_user" },
    ]);
    expect(users.find).toHaveBeenCalledTimes(2);
    expect(users.find).toHaveBeenCalledWith(
      { _id: { $in: [webUserId, unknownId] } },
      { projection: { _id: 1 } }
    );
    expect(users.find).toHaveBeenCalledWith(
      { discordId: { $in: ["555", "never-linked"] } },
      { projection: { _id: 1, discordId: 1 } }
    );
    expect(users.findOne).not.toHaveBeenCalled();

    const { createNotifications } = await import("@/lib/notifications");
    const inputs = vi.mocked(createNotifications).mock.calls[0][0];
    expect(inputs).toHaveLength(3);
    expect(inputs[0]).toMatchObject({
      userId: webUserId,
      type: "ask_refund",
      title: "Ask credited a question back",
      metadata: { href: "https://ask.lakesidegames.net/", source: "ask" },
    });
    expect(inputs[1]).toMatchObject({ userId: discordUserId, type: "ask_watch" });
    expect(inputs[2]).toMatchObject({ userId: discordUserId, title: "Repeat watch" });
    // A missing or foreign url falls back to the Ask origin.
    expect(inputs[1].metadata).toMatchObject({ href: "https://ask.lakesidegames.net" });
  });

  it("rejects a foreign link target back to the Ask origin", async () => {
    const userId = new ObjectId();
    db.collection("users").find.mockReturnValue({ toArray: async () => [{ _id: userId }] });

    const { POST } = await import("./route");
    await POST(
      makeRequest({
        events: [
          {
            userId: userId.toHexString(),
            kind: "ask_refund",
            title: "t",
            body: "b",
            url: "https://evil.example/phish",
          },
        ],
      })
    );
    const { createNotifications } = await import("@/lib/notifications");
    const inputs = vi.mocked(createNotifications).mock.calls[0][0];
    expect(inputs[0].metadata).toMatchObject({ href: "https://ask.lakesidegames.net" });
  });

  it.each([
    "https://ask.lakesidegames.net.evil.example/phish",
    "https://ask.lakesidegames.net@evil.example/phish",
    "https://ask.lakesidegames.net:444/phish",
    "http://ask.lakesidegames.net/phish",
    "https://evil.example/?next=https://ask.lakesidegames.net",
    "https://user:password@ask.lakesidegames.net/question",
    "//ask.lakesidegames.net/question",
    "not a URL",
  ])("falls back for an untrusted notification URL: %s", async (url) => {
    const userId = new ObjectId();
    db.collection("users").find.mockReturnValue({ toArray: async () => [{ _id: userId }] });
    const { POST } = await import("./route");
    const response = await POST(
      makeRequest({
        events: [
          {
            userId: userId.toHexString(),
            kind: "ask_watch",
            title: "t",
            body: "b",
            url,
          },
        ],
      })
    );
    expect(response.status).toBe(200);
    const { createNotifications } = await import("@/lib/notifications");
    expect(vi.mocked(createNotifications).mock.calls[0][0][0].metadata).toMatchObject({
      href: "https://ask.lakesidegames.net",
    });
  });

  it("preserves trusted paths, query strings and fragments", async () => {
    const userId = new ObjectId();
    db.collection("users").find.mockReturnValue({ toArray: async () => [{ _id: userId }] });
    const { POST } = await import("./route");
    const url = "https://ask.lakesidegames.net/question/123?watch=1#answer";
    await POST(
      makeRequest({
        events: [
          {
            userId: userId.toHexString(),
            kind: "ask_watch",
            title: "t",
            body: "b",
            url,
          },
        ],
      })
    );
    const { createNotifications } = await import("@/lib/notifications");
    expect(vi.mocked(createNotifications).mock.calls[0][0][0].metadata).toMatchObject({
      href: url,
    });
  });

  it("401s without the token and 400s malformed bodies", async () => {
    const { requireAskToken } = await import("@/lib/api/requireAskToken");
    vi.mocked(requireAskToken).mockReturnValueOnce(false);
    const { POST } = await import("./route");
    const denied = await POST(makeRequest({ events: [] }));
    expect(denied.status).toBe(401);

    const malformed = await POST(
      makeRequest({ events: [{ kind: "ask_refund", title: "t", body: "b" }] })
    );
    expect(malformed.status).toBe(400);
  });
});
