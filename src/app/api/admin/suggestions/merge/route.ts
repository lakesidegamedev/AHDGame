import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { adminSuggestionMergeSchema } from "@/lib/api/schemas/admin";
import { createNotification } from "@/lib/notifications";
import type { Suggestion } from "@/lib/db/types/suggestion";
import { getSuggestionsCollection } from "@/lib/db/collections/suggestions";
import { getSuggestionCommentsCollection } from "@/lib/db/collections/suggestionComments";

// POST /api/admin/suggestions/merge — Merge multiple suggestions into one.
// Auth: requireAdmin
// Errors: 400, 403, 404
export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, adminSuggestionMergeSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { targetIssueNumber, sourceIssueNumbers } = parsed.data;

    const db = await getDb();
    const coll = getSuggestionsCollection(db);

    const target = await coll.findOne({ issueNumber: targetIssueNumber });
    if (!target) {
      return errorResponse(404, "Target suggestion not found");
    }

    if (target.mergedInto) {
      return errorResponse(400, "Target is already merged into another suggestion");
    }

    const sources: Suggestion[] = [];
    for (const num of sourceIssueNumbers) {
      const src = await coll.findOne({ issueNumber: num });
      if (!src) {
        return errorResponse(404, `Source S#${num} not found`);
      }
      if (src._id.equals(target._id)) {
        return errorResponse(400, "Cannot merge a suggestion into itself");
      }
      if (src.mergedInto) {
        return errorResponse(400, `S#${num} is already merged into another suggestion`);
      }
      sources.push(src);
    }

    const commentsColl = getSuggestionCommentsCollection(db);
    const now = new Date();
    let totalMigratedComments = 0;
    const mergedFromIds: ObjectId[] = [];

    for (const src of sources) {
      // Migrate comments from source to target
      const updateResult = await commentsColl.updateMany(
        { suggestionId: src._id },
        { $set: { suggestionId: target._id } }
      );
      totalMigratedComments += updateResult.modifiedCount;

      // Mark source as merged
      await coll.updateOne(
        { _id: src._id },
        {
          $set: {
            mergedInto: target._id,
            mergedAt: now,
            status: "not_implementing" as const,
            updatedAt: now,
          },
          $push: {
            statusHistory: {
              status: "not_implementing",
              at: now,
              event: "merged",
              source: "admin",
            },
          },
        }
      );

      mergedFromIds.push(src._id);

      // Notify the source reporter
      if (src.userId) {
        await createNotification({
          userId: src.userId,
          type: "player_suggestion_merged",
          title: `Suggestion S#${src.issueNumber} merged`,
          message: `Your suggestion "${src.title}" has been merged into S#${target.issueNumber}: "${target.title}"`,
          metadata: {
            sourceIssueNumber: src.issueNumber,
            targetIssueNumber: target.issueNumber,
            targetSuggestionId: target._id.toString(),
          },
        });
      }
    }

    // Update target: add mergedFrom, recalculate commentCount
    const targetCommentCount = await commentsColl.countDocuments({ suggestionId: target._id });
    await coll.updateOne(
      { _id: target._id },
      {
        $push: { mergedFrom: { $each: mergedFromIds } } as Record<string, unknown>,
        $set: { commentCount: targetCommentCount, updatedAt: now, mergedAt: now },
      }
    );

    return NextResponse.json({
      message: "Merged successfully",
      targetIssueNumber,
      sourceIssueNumbers,
      commentsMigrated: totalMigratedComments,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
