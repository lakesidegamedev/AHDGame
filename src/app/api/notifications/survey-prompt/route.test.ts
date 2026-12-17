import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));

const testUserId = new ObjectId();
let db: MockDb;

async function post(body: unknown) {
  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/api/notifications/survey-prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

beforeEach(async () => {
  vi.resetModules();
  db = createMockDb();
  const notifications = db.collection("notifications");
  notifications.findOne.mockResolvedValue(null);
  notifications.updateMany.mockResolvedValue({ modifiedCount: 0 });
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: testUserId.toString() },
  } as never);
});

describe("POST /api/notifications/survey-prompt", () => {
  it("creates one durable inbox notification for an active survey", async () => {
    const res = await post({
      action: "ensure",
      surveyId: "survey-1",
      surveyIteration: 2,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, created: true });

    const insertOne = db.collectionMocks.notifications!.insertOne;
    expect(insertOne).toHaveBeenCalledOnce();
    expect(insertOne.mock.calls[0][0]).toMatchObject({
      userId: testUserId,
      type: "player_survey",
      title: "A House Divided player survey",
      read: false,
      metadata: { surveyId: "survey-1", surveyIteration: 2, surveyKey: "survey-1_2" },
    });
  });

  it("dedupes on the survey id and iteration", async () => {
    db.collectionMocks.notifications!.findOne.mockResolvedValue({ _id: new ObjectId() });
    const res = await post({ action: "ensure", surveyId: "survey-1", surveyIteration: 2 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, created: false });
    expect(db.collectionMocks.notifications!.insertOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.notifications!.findOne).toHaveBeenCalledWith(
      {
        userId: testUserId,
        type: "player_survey",
        "metadata.surveyKey": "survey-1_2",
      },
      expect.anything()
    );
  });

  it("marks the matching notification read when the player answers", async () => {
    db.collectionMocks.notifications!.updateMany.mockResolvedValue({ modifiedCount: 1 });
    const res = await post({ action: "seen", surveyId: "survey-1", surveyIteration: null });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, updated: 1 });
    expect(db.collectionMocks.notifications!.updateMany).toHaveBeenCalledWith(
      { userId: testUserId, type: "player_survey", "metadata.surveyKey": "survey-1" },
      { $set: { read: true } }
    );
  });

  it("rejects a malformed body before touching the database", async () => {
    const res = await post({ action: "ensure", surveyId: "" });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.notifications!.findOne).not.toHaveBeenCalled();
  });
});
