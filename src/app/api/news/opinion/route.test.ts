import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/db/characterLookup", () => ({ getCharacterByUserId: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const postId = new ObjectId();
const characterId = new ObjectId();

function cursor<T>(docs: T[]) {
  return { sort: () => ({ limit: () => ({ toArray: async () => docs }) }) };
}

function request(body?: unknown) {
  return new Request("http://localhost/api/news/opinion", {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("newsPosts");
  db.collectionMocks["newsPosts"]!.insertOne.mockResolvedValue({ insertedId: postId });
  db.collectionMocks["newsPosts"]!.find.mockReturnValue(
    cursor([
      {
        _id: postId,
        title: "A published op-ed",
        content: "Body",
        authorName: "Writer",
        createdAt: new Date(),
        opinion: { status: "approved" },
        reportCount: 0,
      },
    ])
  );
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getAuthUser } = await import("@/lib/auth");
  vi.mocked(getAuthUser).mockResolvedValue(null);
  const { getCharacterByUserId } = await import("@/lib/db/characterLookup");
  vi.mocked(getCharacterByUserId).mockResolvedValue({
    _id: characterId,
    name: "Writer",
    party: "D",
    countryId: "US",
  } as never);
});

describe("GET /api/news/opinion", () => {
  it("lists approved op-eds publicly", async () => {
    const { GET } = await import("./route");
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      posts: [{ id: postId.toHexString(), status: "approved" }],
    });
  });

  it("refuses the pending queue without a moderator", async () => {
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/news/opinion?status=pending"));
    expect(response.status).toBe(403);
  });
});

describe("POST /api/news/opinion", () => {
  it("creates a pending in-character submission", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
    const { POST } = await import("./route");
    const response = await POST(
      request({ title: "A serious op-ed", content: "x".repeat(420), inCharacter: true })
    );
    expect(response.status).toBe(200);
    expect(db.collectionMocks["newsPosts"]!.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "A serious op-ed",
        opinion: expect.objectContaining({
          status: "pending",
          submittedByCharacterId: characterId,
        }),
      })
    );
  });

  it("rejects an out-of-character submission", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
    const { POST } = await import("./route");
    const response = await POST(
      request({ title: "A serious op-ed", content: "x".repeat(420), inCharacter: false })
    );
    expect(response.status).toBe(400);
  });
});
