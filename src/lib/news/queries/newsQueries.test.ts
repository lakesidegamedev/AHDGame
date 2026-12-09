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

describe("getNewsFeed feed separation", () => {
  beforeEach(async () => {
    await db.collection("newsPosts").insertMany([
      {
        _id: new ObjectId(),
        authorId,
        authorName: "Reporter",
        authorParty: "1",
        feedType: "advertisement",
        title: "Campaign Ad",
        content: "Vote now",
        reactions: { agree: 0, disagree: 0 },
        createdAt: new Date("2026-12-08T10:30:00Z"),
      },
      {
        _id: new ObjectId(),
        authorId: new ObjectId(),
        authorName: "National Wire Service",
        authorParty: null,
        isSystem: true,
        category: "executive",
        title: "Executive Order Issued",
        content: "Governor signed an order.",
        reactions: { agree: 0, disagree: 0 },
        createdAt: new Date("2026-12-08T11:00:00Z"),
      },
      {
        _id: new ObjectId(),
        authorId: new ObjectId(),
        authorName: "National Wire Service",
        authorParty: null,
        isSystem: true,
        category: "general",
        title: "Cyber Operation Attributed",
        content: "Investigators traced a cyber operation.",
        reactions: { agree: 0, disagree: 0 },
        createdAt: new Date("2026-12-08T11:30:00Z"),
      },
    ] as never);
  });

  it("separates player articles, National Wire Service dispatches, and sponsored ads", async () => {
    const articles = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "article",
      userId: null,
    });
    expect(articles.posts.map((post) => post.title)).toEqual(["Shared Headline"]);

    const wire = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "wire",
      userId: null,
    });
    expect(wire.posts.map((post) => post.title)).toEqual([
      "Cyber Operation Attributed",
      "Executive Order Issued",
    ]);

    const ads = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "advertisement",
      userId: null,
    });
    expect(ads.posts.map((post) => post.title)).toEqual(["Campaign Ad"]);
  });

  it("filters wire posts by category with isolated cache keys", async () => {
    const allWire = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "wire",
      userId: null,
    });
    expect(allWire.posts).toHaveLength(2);

    const executiveWire = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "wire",
      category: "executive",
      userId: null,
    });
    expect(executiveWire.posts.map((post) => post.title)).toEqual(["Executive Order Issued"]);

    const generalWire = await getNewsFeed(db, {
      limit: 20,
      offset: 0,
      authorId: null,
      feed: "wire",
      category: "general",
      userId: null,
    });
    expect(generalWire.posts.map((post) => post.title)).toEqual(["Cyber Operation Attributed"]);
  });
});
