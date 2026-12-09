/**
 * GET  /api/news/opinion — approved op-eds; moderators may request the pending queue.
 * POST /api/news/opinion — submit an in-character op-ed for editorial review.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { NewsPost } from "@/lib/db/types";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { usersCollection } from "@/lib/db/repositories/users";
import { createNotifications } from "@/lib/notifications";
import { validateOpinionDraft } from "@/lib/news/opinion/rules";

const submitSchema = z.object({
  title: z.string(),
  content: z.string(),
  /** Explicit in-character attestation; the desk does not accept out-of-character posts. */
  inCharacter: z.literal(true),
});

// GET /api/news/opinion?countryId=US&status=pending
// Auth: public for approved pieces; moderator for the pending queue.
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const countryId = url.searchParams.get("countryId");
    const status = url.searchParams.get("status") ?? "approved";
    if (status !== "approved" && status !== "pending" && status !== "rejected") {
      return errorResponse(400, "Invalid status");
    }
    const db = await getDb();
    if (status !== "approved") {
      const user = await getAuthUser().catch(() => null);
      if (!user?.isModerator) return errorResponse(403, "Moderator access required");
    }
    const filter: Record<string, unknown> = { "opinion.status": status };
    if (countryId) filter["opinion.countryId"] = countryId;
    const posts = await newsPostsCollection(db)
      .find(filter, {
        projection: {
          title: 1,
          content: 1,
          authorName: 1,
          createdAt: 1,
          opinion: 1,
          reportCount: 1,
        },
      })
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray();
    return NextResponse.json({
      posts: posts.map((post) => ({
        id: post._id.toHexString(),
        title: post.title ?? "",
        content: post.content,
        authorName: post.authorName,
        createdAt: post.createdAt,
        countryId: post.opinion?.countryId ?? null,
        status: post.opinion?.status ?? "pending",
        reportCount: post.reportCount ?? 0,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/news/opinion — submit for review.
// Auth: requireBasicAuth
export async function POST(request: Request) {
  try {
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to submit an op-ed");
    const limit = checkRateLimit(`news:opinion:${user.userId}`, 5, 3_600_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, submitSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const validation = validateOpinionDraft(parsed.data);
    if (!validation.ok) return errorResponse(400, validation.error);

    const db = await getDb();
    const character = await getCharacterByUserId(db, user.userId);
    if (!character) return errorResponse(403, "A character is required to submit an op-ed");

    const now = new Date();
    const post: Omit<NewsPost, "_id"> = {
      authorId: character._id,
      authorName: character.name,
      authorParty: character.party,
      title: validation.draft.title,
      content: validation.draft.content,
      feedType: "article",
      opinion: {
        status: "pending",
        submittedByCharacterId: character._id,
        countryId: character.countryId,
      },
      reactions: { agree: 0, disagree: 0 },
      replyCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    const inserted = await newsPostsCollection<Omit<NewsPost, "_id">>(db).insertOne(post);

    // Notify admins and moderators that a new op-ed awaits their approval, so
    // submissions do not sit in the pending queue unnoticed.
    try {
      const moderators = await usersCollection(db)
        .find(
          {
            $or: [
              { role: "moderator" },
              { role: "admin" },
              { isAdmin: true },
              { isModerator: true },
            ],
          },
          { projection: { _id: 1 } }
        )
        .toArray();
      const inputs = moderators
        .filter((m) => m._id && m._id.toString() !== "000000000000000000000000")
        .map((m) => ({
          userId: m._id,
          type: "system" as const,
          title: "Op-ed awaiting review",
          message: `${character.name} submitted an op-ed for editorial review: ${validation.draft.title}`,
          metadata: { newsPostId: inserted.insertedId.toHexString() },
        }));
      if (inputs.length > 0) await createNotifications(inputs, db);
    } catch {
      // Non-fatal: notification failure must not block submission.
    }

    return NextResponse.json({ ok: true, id: inserted.insertedId.toHexString() });
  } catch (error) {
    return handleRouteError(error);
  }
}
