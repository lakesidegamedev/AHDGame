/**
 * PATCH /api/news/opinion/[id] — moderator approves or rejects a submitted op-ed.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import type { NewsPost } from "@/lib/db/types";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";

const decisionSchema = z.object({
  status: z.enum(["approved", "rejected"]),
  note: z.string().max(500).optional(),
});

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid op-ed id");
    const user = await getAuthUser().catch(() => null);
    if (!user?.isModerator) return errorResponse(403, "Moderator access required");
    const parsed = await parseJsonBody(request, decisionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const now = new Date();
    const updated = await newsPostsCollection(db).updateOne(
      { _id: new ObjectId(id), "opinion.status": { $in: ["pending", "approved", "rejected"] } },
      {
        $set: {
          "opinion.status": parsed.data.status,
          "opinion.decidedBy": new ObjectId(user.userId),
          "opinion.decidedAt": now,
          ...(parsed.data.note ? { "opinion.note": parsed.data.note } : {}),
          "moderation.status": parsed.data.status === "rejected" ? "hidden" : "visible",
          "moderation.actionedAt": now,
          "moderation.actionedBy": new ObjectId(user.userId),
          updatedAt: now,
        },
      }
    );
    if (updated.matchedCount !== 1) return errorResponse(404, "Op-ed not found");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
