import type { Db, ObjectId } from "mongodb";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { withPublicNewsVisibility } from "@/lib/news/publicModeration";

/** Recent public articles for a character profile, without feed enrichment reads. */
export async function getProfileArticles(db: Db, authorId: ObjectId) {
  const posts = await newsPostsCollection(db)
    .find(
      withPublicNewsVisibility({
        authorId,
        parentId: { $exists: false },
        isSystem: { $ne: true },
        feedType: { $ne: "advertisement" },
      }),
      { projection: { title: 1, content: 1, createdAt: 1, publisher: 1 } }
    )
    .sort({ createdAt: -1 })
    .limit(3)
    .toArray();
  return posts.map((post) => ({
    id: post._id.toHexString(),
    title: post.title?.trim() || null,
    content: post.content,
    ...(post.publisher ? { publisher: post.publisher } : {}),
    createdAt: post.createdAt.toISOString(),
  }));
}
