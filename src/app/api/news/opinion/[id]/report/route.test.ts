import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const postId = new ObjectId();

const params = { params: Promise.resolve({ id: postId.toHexString() }) };

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("newsPosts");
  db.collectionMocks["newsPosts"]!.findOneAndUpdate.mockResolvedValue({
    _id: postId,
    reportCount: 3,
  });
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
  const { getAuthUser } = await import("@/lib/auth");
  vi.mocked(getAuthUser).mockResolvedValue({ userId: new ObjectId().toHexString() } as never);
});

describe("POST /api/news/opinion/[id]/report", () => {
  it("hides a piece once the report threshold is reached", async () => {
    const { POST } = await import("./route");
    const response = await POST(new Request("http://localhost/report", { method: "POST" }), params);
    expect(response.status).toBe(200);
    expect(db.collectionMocks["newsPosts"]!.updateOne).toHaveBeenCalledWith(
      { _id: postId },
      {
        $set: {
          "opinion.status": "pending",
          "moderation.status": "hidden",
          "moderation.actionedAt": expect.any(Date),
          "moderation.reason": "report_threshold",
        },
      }
    );
  });

  it("does not hide a piece below the threshold", async () => {
    db.collectionMocks["newsPosts"]!.findOneAndUpdate.mockResolvedValue({
      _id: postId,
      reportCount: 1,
    });
    const { POST } = await import("./route");
    const response = await POST(new Request("http://localhost/report", { method: "POST" }), params);
    expect(response.status).toBe(200);
    expect(db.collectionMocks["newsPosts"]!.updateOne).not.toHaveBeenCalled();
  });
});
