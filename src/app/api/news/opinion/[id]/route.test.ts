import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));

let db: MockDb;
const postId = new ObjectId();

function request(body: unknown) {
  return new Request(`http://localhost/api/news/opinion/${postId.toHexString()}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: postId.toHexString() }) };

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("newsPosts");
  db.collectionMocks["newsPosts"]!.updateOne.mockResolvedValue({
    matchedCount: 1,
    modifiedCount: 1,
  });
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getAuthUser } = await import("@/lib/auth");
  vi.mocked(getAuthUser).mockResolvedValue(null);
});

describe("PATCH /api/news/opinion/[id]", () => {
  it("refuses a non-moderator", async () => {
    const { PATCH } = await import("./route");
    const response = await PATCH(request({ status: "approved" }), params);
    expect(response.status).toBe(403);
  });

  it("lets a moderator approve a pending piece", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: new ObjectId().toHexString(),
      isModerator: true,
    } as never);
    const { PATCH } = await import("./route");
    const response = await PATCH(request({ status: "approved" }), params);
    expect(response.status).toBe(200);
    expect(db.collectionMocks["newsPosts"]!.updateOne).toHaveBeenCalledWith(
      { _id: postId, "opinion.status": { $in: ["pending", "approved", "rejected"] } },
      expect.objectContaining({
        $set: expect.objectContaining({
          "opinion.status": "approved",
          "moderation.status": "visible",
        }),
      })
    );
  });

  it("hides a rejected piece", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: new ObjectId().toHexString(),
      isModerator: true,
    } as never);
    const { PATCH } = await import("./route");
    const response = await PATCH(request({ status: "rejected", note: "Off topic" }), params);
    expect(response.status).toBe(200);
    expect(db.collectionMocks["newsPosts"]!.updateOne.mock.calls[0][1].$set).toMatchObject({
      "opinion.status": "rejected",
      "moderation.status": "hidden",
      "opinion.note": "Off topic",
    });
  });
});
