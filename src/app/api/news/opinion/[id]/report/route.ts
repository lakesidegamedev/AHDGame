/**
 * POST /api/news/opinion/[id]/report — report an op-ed. Three reports hide it
 * and return it to the moderator queue.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { NewsPost } from "@/lib/db/types";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { OPINION_AUTO_HIDE_REPORTS } from "@/lib/news/opinion/rules";

type Params = { params: Promise<{ id: string }> };

export async function POST(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid op-ed id");
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to report");
    const limit = checkRateLimit(`news:opinion:report:${user.userId}`, 10, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const db = await getDb();
    const post = await newsPostsCollection(db).findOneAndUpdate(
      { _id: new ObjectId(id), "opinion.status": "approved" },
      { $inc: { reportCount: 1 } },
      { returnDocument: "after", projection: { reportCount: 1 } }
    );
    if (!post) return errorResponse(404, "Op-ed not found");
    if ((post.reportCount ?? 0) >= OPINION_AUTO_HIDE_REPORTS) {
      await newsPostsCollection(db).updateOne(
        { _id: post._id },
        {
          $set: {
            "opinion.status": "pending",
            "moderation.status": "hidden",
            "moderation.actionedAt": new Date(),
            "moderation.reason": "report_threshold",
          },
        }
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
