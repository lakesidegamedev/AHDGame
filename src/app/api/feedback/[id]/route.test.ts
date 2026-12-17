import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { requireBasicAuth, getDb, findFeedback, findUser } = vi.hoisted(() => ({
  requireBasicAuth: vi.fn(),
  getDb: vi.fn(),
  findFeedback: vi.fn(),
  findUser: vi.fn(),
}));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth }));
vi.mock("@/lib/mongodb", () => ({ getDb }));

const userId = new ObjectId();
const issueId = new ObjectId();
const now = new Date();
const issue = {
  _id: issueId,
  issueNumber: 7,
  userId,
  title: "Test feedback",
  createdAt: now,
  updatedAt: now,
};

async function expectPrivateFeedback(status: number, id = "7") {
  const res = await GET(new Request(`https://game.example/api/feedback/${id}`), {
    params: Promise.resolve({ id }),
  });
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store, private");
  return res;
}

describe("feedback detail response cache policy", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireBasicAuth.mockResolvedValue({ ok: true, user: { userId: userId.toHexString() } });
    getDb.mockResolvedValue({
      collection: vi.fn((name: string) => ({
        findOne: name === "feedback" ? findFeedback : findUser,
      })),
    });
    findFeedback.mockResolvedValue(issue);
    findUser.mockResolvedValue({ username: "test-player" });
  });

  it("marks the owner's feedback detail as private", async () => {
    const response = await expectPrivateFeedback(200);
    expect(await response.json()).toMatchObject({ title: "Test feedback" });
  });

  it("marks invalid IDs as private", async () => {
    await expectPrivateFeedback(400, "invalid");
  });

  it("marks auth rejections as private", async () => {
    requireBasicAuth.mockResolvedValue({
      ok: false,
      response: NextResponse.json({}, { status: 401 }),
    });
    await expectPrivateFeedback(401);
  });

  it("marks an ownership rejection as private", async () => {
    const otherUserId = new ObjectId().toHexString();
    requireBasicAuth.mockResolvedValue({ ok: true, user: { userId: otherUserId } });
    await expectPrivateFeedback(403);
  });

  it("marks missing issues as private", async () => {
    findFeedback.mockResolvedValue(null);
    await expectPrivateFeedback(404);
  });
});
