import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { syncSuggestionToGitHub } from "@/lib/github";
import { parseObjectId } from "@/lib/utils/objectId";
import { parseJsonBody } from "@/lib/api/validate";
import { adminSuggestionPatchSchema } from "@/lib/api/schemas/admin";
import { createNotification } from "@/lib/notifications";
import type { Suggestion, SuggestionHistoryEntry } from "@/lib/db/types/suggestion";
import { getSuggestionsCollection } from "@/lib/db/collections/suggestions";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { markSuggestionThreadRead } from "@/lib/suggestions/readState";
import { suggestionTimeline } from "@/lib/suggestions/timeline";
import {
  announceSuggestionCompletion,
  countImplementedSuggestions,
  isSuggestionDoneStatus,
} from "@/lib/suggestions/completionAnnouncement";
import {
  discordSubmitHandleForChip,
  discordSubmitPrimaryLabel,
} from "@/lib/suggestions/discordSubmitAttribution";
import { servicesConfig } from "@/lib/config/services";
import { usersCollection } from "@/lib/db/repositories/users";
import { suggestionReadsCollection } from "@/lib/db/repositories/suggestionReads";
import type { Document } from "mongodb";
import { suggestionCommentsCollection } from "@/lib/db/repositories/suggestionComments";

async function findSuggestionByAdminId(db: Db, id: string): Promise<Suggestion | null> {
  const coll = getSuggestionsCollection(db);
  const issueNum = parseInt(id, 10);
  if (!isNaN(issueNum) && issueNum >= 1) {
    const byNum = await coll.findOne({ issueNumber: issueNum });
    if (byNum) return byNum;
  }
  const oid = parseObjectId(id);
  if (oid) return coll.findOne({ _id: oid });
  return null;
}

// GET /api/admin/suggestions/[id] — Full suggestion for admin triage (includes adminNotes).
// Auth: requireAdmin
// Errors: 403, 404
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const suggestion = await findSuggestionByAdminId(db, id);

    if (!suggestion) {
      return errorResponse(404, "Suggestion not found");
    }

    let reporterUsername: string | null = null;
    let reporterDiscordUsername: string | null = null;
    let reporterCharacterName: string | null = null;
    if (suggestion.userId) {
      const [u, character] = await Promise.all([
        usersCollection(db).findOne(
          { _id: suggestion.userId },
          { projection: { username: 1, discordUsername: 1 } }
        ),
        getCharacterByUserId(db, suggestion.userId),
      ]);
      reporterUsername = u?.username ?? null;
      reporterDiscordUsername = u?.discordUsername ?? null;
      reporterCharacterName = character?.name ?? null;
    } else {
      reporterCharacterName = discordSubmitPrimaryLabel(suggestion);
      reporterDiscordUsername = discordSubmitHandleForChip(suggestion);
    }

    await markSuggestionThreadRead(db, new ObjectId(auth.admin.userId), suggestion._id);

    return NextResponse.json({
      id: suggestion._id.toString(),
      issueNumber: suggestion.issueNumber,
      category: suggestion.category,
      gameSystem: suggestion.gameSystem,
      title: suggestion.title,
      description: suggestion.description,
      impact: suggestion.impact ?? null,
      priority: suggestion.priority ?? null,
      status: suggestion.status,
      adminNotes: suggestion.adminNotes ?? "",
      implementationNote: suggestion.implementationNote ?? "",
      timeline: suggestionTimeline(suggestion),
      reporterImplementedCount: await countImplementedSuggestions(db, suggestion),
      screenshotUrl: suggestion.screenshotUrl ?? null,
      githubIssueUrl: suggestion.githubIssueUrl ?? null,
      githubIssueNumber: suggestion.githubIssueNumber ?? null,
      commentCount: suggestion.commentCount ?? 0,
      context: suggestion.context,
      reporterUsername,
      reporterDiscordUsername,
      reporterCharacterName,
      createdAt: suggestion.createdAt.toISOString(),
      updatedAt: suggestion.updatedAt.toISOString(),
      statusChangedAt: suggestion.statusChangedAt?.toISOString(),
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

// PATCH /api/admin/suggestions/[id] — Update suggestion status / admin notes (player forum).
// Auth: requireAdmin
// Errors: 400, 403, 404
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
    const { admin } = auth;

    const { id } = await params;
    const parsed = await parseJsonBody(request, adminSuggestionPatchSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { status, adminNotes, implementationNote, publicUpdate, publicUpdateStage } = parsed.data;

    const db = await getDb();
    const coll = getSuggestionsCollection(db);

    const suggestion = await findSuggestionByAdminId(db, id);

    if (!suggestion) {
      return errorResponse(404, "Suggestion not found");
    }

    const now = new Date();
    const previousStatus = suggestion.status;
    const nextStatus = status ?? previousStatus;
    const statusChanged = nextStatus !== previousStatus;
    const updates: Record<string, unknown> = { updatedAt: now };
    if (statusChanged) {
      updates.status = nextStatus;
      updates.statusChangedAt = now;
      updates.statusChangedBy = new ObjectId(admin.userId);
    }

    if (implementationNote && implementationNote !== suggestion.implementationNote) {
      updates.implementationNote = implementationNote;
    }
    const becomesDone =
      statusChanged && isSuggestionDoneStatus(nextStatus) && !suggestion.completionAnnouncedAt;
    if (becomesDone && !implementationNote && !suggestion.implementationNote?.trim()) {
      return errorResponse(400, "Describe what changed before marking a suggestion completed.");
    }

    if (adminNotes !== undefined && adminNotes.trim() !== (suggestion.adminNotes ?? "")) {
      updates.adminNotes = adminNotes.trim();
    }

    const lastEntry = suggestion.statusHistory?.at(-1);
    const newMessage =
      publicUpdate &&
      (statusChanged ||
        lastEntry?.publicUpdate !== publicUpdate ||
        lastEntry?.publicUpdateStage !== publicUpdateStage)
        ? publicUpdate
        : undefined;
    const message =
      newMessage ?? (becomesDone ? implementationNote || suggestion.implementationNote : undefined);
    const entry: SuggestionHistoryEntry | undefined =
      statusChanged || message
        ? {
            status: nextStatus,
            at: now,
            by: admin.userId,
            source: "admin",
            ...(!statusChanged && { event: "update" as const }),
            ...(message && { publicUpdate: message }),
            ...(newMessage && publicUpdateStage && { publicUpdateStage }),
          }
        : undefined;

    if (!entry && Object.keys(updates).length <= 1) {
      return NextResponse.json({ message: "No changes" });
    }

    const history = entry ? [entry] : [];
    if (statusChanged && suggestion.statusChangedAt) {
      const previousAt = suggestion.statusChangedAt;
      const previousKind = previousStatus === "not_reviewed" ? "reopened" : previousStatus;
      const alreadyRecorded = suggestion.statusHistory?.some(
        (record) =>
          record.status === previousStatus && new Date(record.at).getTime() === previousAt.getTime()
      );
      if (
        !alreadyRecorded &&
        suggestionTimeline(suggestion).some(
          (event) => event.kind === previousKind && event.at === previousAt.toISOString()
        )
      ) {
        history.unshift({ status: previousStatus, at: previousAt });
      }
    }

    const written = await coll.updateOne(
      { _id: suggestion._id, status: previousStatus, updatedAt: suggestion.updatedAt },
      { $set: updates, ...(history.length && { $push: { statusHistory: { $each: history } } }) }
    );
    if (!written.matchedCount) {
      return errorResponse(409, "This suggestion changed. Refresh it and try again.");
    }

    const githubIssueNum =
      suggestion.githubIssueNumber ??
      (() => {
        if (!suggestion.githubIssueUrl) return null;
        const match = suggestion.githubIssueUrl.match(/\/issues\/(\d+)/);
        return match ? parseInt(match[1], 10) : null;
      })();

    if (
      (statusChanged || updates.adminNotes !== undefined) &&
      githubIssueNum &&
      servicesConfig.gitToken() &&
      servicesConfig.githubRepo()
    ) {
      const adminUser = await usersCollection(db).findOne(
        { _id: new ObjectId(admin.userId) },
        { projection: { username: 1 } }
      );
      await syncSuggestionToGitHub({
        githubIssueNumber: githubIssueNum,
        previousStatus: statusChanged ? previousStatus : undefined,
        newStatus: statusChanged ? nextStatus : undefined,
        previousAdminNotes: updates.adminNotes !== undefined ? suggestion.adminNotes : undefined,
        newAdminNotes:
          updates.adminNotes !== undefined ? (updates.adminNotes as string) : undefined,
        adminUsername: adminUser?.username,
      });
    }

    if (statusChanged && suggestion.userId) {
      const newStatus = nextStatus;
      const title = `Suggestion S#${suggestion.issueNumber} updated`;
      const message = `Your suggestion "${suggestion.title}" is now ${newStatus.replace(/_/g, " ")}.`;

      await createNotification({
        userId: suggestion.userId,
        type: "player_suggestion_status_changed",
        title,
        message,
        metadata: {
          suggestionIssueNumber: suggestion.issueNumber,
          suggestionId: suggestion._id.toString(),
          previousStatus,
          newStatus,
        },
      });
    }

    let announcement: string | undefined;
    if (becomesDone) {
      const fresh = await coll.findOne({ _id: suggestion._id });
      if (fresh) announcement = await announceSuggestionCompletion(db, fresh);
    }

    return NextResponse.json({
      message: "Updated",
      ...(announcement ? { announcement } : {}),
      issueNumber: suggestion.issueNumber,
      status: nextStatus,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

// DELETE /api/admin/suggestions/[id] — Delete a single suggestion and cascade.
// Auth: requireAdmin
// Errors: 403, 404
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const suggestion = await findSuggestionByAdminId(db, id);
    if (!suggestion) {
      return errorResponse(404, "Suggestion not found");
    }

    const coll = getSuggestionsCollection(db);
    const commentsColl = suggestionCommentsCollection<Document>(db);
    const readsColl = suggestionReadsCollection<Document>(db);

    const [cDel, rDel] = await Promise.all([
      commentsColl.deleteMany({ suggestionId: suggestion._id }),
      readsColl.deleteMany({ suggestionId: suggestion._id }),
    ]);

    await coll.deleteOne({ _id: suggestion._id });

    if (suggestion.userId) {
      await createNotification({
        userId: suggestion.userId,
        type: "player_suggestion_status_changed",
        title: `Suggestion S#${suggestion.issueNumber} removed`,
        message: `Your suggestion "${suggestion.title}" has been removed by an administrator.`,
        metadata: {
          suggestionIssueNumber: suggestion.issueNumber,
          suggestionId: suggestion._id.toString(),
          previousStatus: suggestion.status,
          newStatus: "deleted",
        },
      });
    }

    return NextResponse.json({
      message: "Deleted",
      issueNumber: suggestion.issueNumber,
      deletedComments: cDel.deletedCount,
      deletedReads: rDel.deletedCount,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
