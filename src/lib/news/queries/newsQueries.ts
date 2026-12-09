import { formatSectorTypeSlugsInText } from "@/lib/utils/formatSectorTypeSlugsInText";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { badRequest } from "@/lib/api/errors";
import { ObjectId, type Db } from "mongodb";
import type { NewsCategory, NewsPost } from "@/lib/db/types/newsPost";
import { isWireNewsCategory } from "@/lib/news/types";
import { withPublicNewsVisibility } from "@/lib/news/publicModeration";
import {
  serializeNewsPost,
  serializeNewsReply,
  type NewsAuthorPresentation,
  type NewsPostView,
  type NewsReplyView,
} from "@/lib/news/dto/newsView";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { newsReactionsCollection } from "@/lib/db/repositories/newsReactions";

export type NewsSort = "newest" | "popular";

const NEWS_FEED_CACHE_TTL_MS = 15_000;
const MAX_NEWS_FEED_CACHE_ENTRIES = 25;

type CachedNewsFeed = {
  posts: NewsPost[];
  authorPresentationMap: Map<string, NewsAuthorPresentation>;
  expiresAt: number;
};

const newsFeedCache = new WeakMap<Db, Map<string, CachedNewsFeed>>();

export function invalidateNewsFeedCache(db?: Db): void {
  if (db) newsFeedCache.delete(db);
}

export interface GetNewsFeedInput {
  limit: number;
  offset: number;
  authorId: string | null;
  feed: string | null;
  category?: NewsCategory | null;
  userId: string | null;
  sort?: NewsSort;
}

export async function getNewsFeed(
  db: Db,
  { limit, offset, authorId, feed, category, userId, sort }: GetNewsFeedInput
): Promise<{ posts: NewsPostView[] }> {
  const feedParam = feed ?? "article";
  const sortParam: NewsSort = feedParam === "article" && sort === "popular" ? "popular" : "newest";
  const normalizedCategory = feedParam === "wire" && isWireNewsCategory(category) ? category : "";
  const normalizedAuthorId =
    feedParam !== "wire" && authorId && ObjectId.isValid(authorId) ? authorId : "";
  const userOid = userId ? new ObjectId(userId) : null;
  const cacheKey = `${feedParam}:${sortParam}:${normalizedCategory}:${limit}:${offset}:${normalizedAuthorId}`;
  const now = Date.now();

  let bucket = newsFeedCache.get(db);
  let cached = bucket?.get(cacheKey);
  if (!cached || cached.expiresAt <= now) {
    const query: Record<string, unknown> = { parentId: { $exists: false } };
    if (feedParam === "wire") {
      query.isSystem = true;
      if (normalizedCategory) {
        query.category = normalizedCategory;
      }
    } else if (feedParam === "ticker") {
      query.isSystem = { $ne: true };
    } else if (feedParam === "advertisement") {
      query.feedType = "advertisement";
      query.isSystem = { $ne: true };
    } else {
      query.isSystem = { $ne: true };
      query.feedType = { $ne: "advertisement" };
    }
    if (normalizedAuthorId) {
      query.authorId = new ObjectId(normalizedAuthorId);
    }

    const visible = withPublicNewsVisibility(query);
    const news = newsPostsCollection(db);
    const posts =
      sortParam === "popular"
        ? await news
            .aggregate<NewsPost>([
              { $match: visible },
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
              { $skip: offset },
              { $limit: limit },
              { $unset: "popularity" },
            ])
            .toArray()
        : await news.find(visible).sort({ createdAt: -1 }).skip(offset).limit(limit).toArray();

    const authorPresentationMap = await getAuthorPresentationMap(db, posts);
    if (!bucket) {
      bucket = new Map();
      newsFeedCache.set(db, bucket);
    }
    if (bucket.size >= MAX_NEWS_FEED_CACHE_ENTRIES && !bucket.has(cacheKey)) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey !== undefined) bucket.delete(oldestKey);
    }
    cached = {
      posts,
      authorPresentationMap,
      expiresAt: now + NEWS_FEED_CACHE_TTL_MS,
    };
    bucket.set(cacheKey, cached);
  }

  const { posts, authorPresentationMap } = cached;
  const userReactionMap = await getUserReactionMap(db, posts, userOid);

  return {
    posts: posts.map((post) => {
      const author =
        authorPresentationMap.get(post.authorId.toString()) ?? emptyAuthorPresentation();
      const title = post.title
        ? post.isSystem
          ? formatSectorTypeSlugsInText(post.title)
          : post.title
        : null;
      const content = post.isSystem ? formatSectorTypeSlugsInText(post.content) : post.content;
      return serializeNewsPost(
        post,
        author,
        userReactionMap.get(post._id.toString()) ?? null,
        title,
        content
      );
    }),
  };
}

export async function getNewsReplies(
  db: Db,
  postId: string
): Promise<{ replies: NewsReplyView[] }> {
  if (!ObjectId.isValid(postId)) {
    throw badRequest("Invalid post ID");
  }

  const postOid = new ObjectId(postId);
  const replies = await newsPostsCollection(db)
    .find({ parentId: postOid })
    .sort({ createdAt: 1 })
    .limit(50)
    .toArray();

  const authorPresentationMap = await getAuthorPresentationMap(db, replies);

  return {
    replies: replies.map((reply) => {
      const author =
        authorPresentationMap.get(reply.authorId.toString()) ?? emptyAuthorPresentation();
      return serializeNewsReply(reply, author.authorBorderKey, author.authorTintColor);
    }),
  };
}

async function getUserReactionMap(
  db: Db,
  posts: NewsPost[],
  userId: ObjectId | null
): Promise<Map<string, "agree" | "disagree">> {
  if (!userId || posts.length === 0) {
    return new Map();
  }

  const reactions = await newsReactionsCollection(db)
    .find({ postId: { $in: posts.map((post) => post._id) }, userId })
    .toArray();

  return new Map(reactions.map((reaction) => [reaction.postId.toString(), reaction.reaction]));
}

async function getAuthorPresentationMap(
  db: Db,
  posts: NewsPost[]
): Promise<Map<string, NewsAuthorPresentation>> {
  const authorIds = [
    ...new Set(posts.filter((post) => !post.isSystem).map((post) => post.authorId.toString())),
  ];
  if (authorIds.length === 0) {
    return new Map();
  }

  const authorOids = authorIds.map((id) => new ObjectId(id));
  const characters = await charactersCollection(db)
    .find({ _id: { $in: authorOids } }, { projection: { _id: 1, sequentialId: 1, userId: 1 } })
    .toArray();

  const borderMap = await fetchBordersByUserIds(
    db,
    characters.map((character) => character.userId)
  );

  return new Map(
    characters.map((character) => [
      character._id.toString(),
      {
        authorSequentialId: character.sequentialId ?? null,
        authorBorderKey: borderMap.get(character.userId.toString())?.borderKey ?? null,
        authorTintColor: borderMap.get(character.userId.toString())?.tintColor ?? null,
      },
    ])
  );
}

function emptyAuthorPresentation(): NewsAuthorPresentation {
  return {
    authorSequentialId: null,
    authorBorderKey: null,
    authorTintColor: null,
  };
}
