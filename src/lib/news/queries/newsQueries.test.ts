import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getNewsFeed, invalidateNewsFeedCache } from "./newsQueries";

vi.mock("@/lib/db/patreonBorders", () => ({
  fetchBordersByUserIds: vi.fn(async () => new Map()),
}));

let db: Db;
const postId = new ObjectId();
const authorId = new ObjectId();
const authorUserId = new ObjectId();
const userA = new ObjectId();
const userB = new ObjectId();

beforeEach(async () => {
  vi.useRealTimers();
  db = createInMemoryDb() as unknown as Db;
  invalidateNewsFeedCache(db);

  await db.collection("characters").insertOne({
    _id: authorId,
    userId: authorUserId,
    name: "Reporter",
    sequentialId: 7,
    party: "1",
  } as never);

  await db.collection("newsPosts").insertOne({
    _id: postId,
    authorId,
    authorName: "Reporter",
    authorParty: "1",
    feedType: "article",
    title: "Shared Headline",
    content: "Body",
    reactions: { agree: 1, disagree: 0 },
    createdAt: new Date("2026-12-08T10:00:00Z"),
  } as never);

  await db.collection("newsReactions").insertOne({
    _id: new ObjectId(),
    postId,
    userId: userA,
    reaction: "agree",
  } as never);
});

describe("getNewsFeed shared cache", () => {
  it("reuses shared post queries across users without leaking per-user reactions", async () => {
    const findSpy = vi.spyOn(db.collection("newsPosts"), "find");

    const resA = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "article",
      userId: userA.toString(),
    });
    const resB = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "article",
      userId: userB.toString(),
    });

    expect(findSpy).toHaveBeenCalledTimes(1);
    expect(resA.posts[0].userReaction).toBe("agree");
    expect(resB.posts[0].userReaction).toBeNull();
  });

  it("refreshes immediately when invalidated", async () => {
    await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "article",
      userId: null,
    });

    await db.collection("newsPosts").insertOne({
      _id: new ObjectId(),
      authorId,
      authorName: "Reporter",
      authorParty: "1",
      feedType: "article",
      title: "Breaking News",
      content: "Fresh",
      reactions: { agree: 0, disagree: 0 },
      createdAt: new Date("2026-12-08T11:00:00Z"),
    } as never);

    const beforeInvalidation = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "article",
      userId: null,
    });
    expect(beforeInvalidation.posts).toHaveLength(1);

    invalidateNewsFeedCache(db);
    const afterInvalidation = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "article",
      userId: null,
    });
    expect(afterInvalidation.posts).toHaveLength(2);
  });
});
