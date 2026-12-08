import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireModerator } from "@/lib/api/requireModerator";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createModAuditLog } from "@/lib/modAuditLog";
import { getSupporterRequestsCollection } from "@/lib/db/collections/supporterRequests";
import type { User } from "@/lib/db/types/user";
import { notifySubmitterOfSupporterDecision } from "@/lib/supporter/reviewNotifications";
import { usersCollection } from "@/lib/db/repositories/users";

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

// POST /api/moderator/supporter-requests/[id]/reject — reject a pending
// supporter request with an optional reason.
// Auth: requireModerator
// Errors: 400, 403, 404, 409
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const auth = await requireModerator();
    if (!auth.ok) return auth.response;
    const { user: moderator } = auth;

    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid request ID.");
    }

    let reason: string | undefined;
    if (request.headers.get("content-length")) {
      const parsed = await parseJsonBody(request, bodySchema);
      if (!parsed.success) {
        return errorResponse(parsed.status, parsed.error);
      }
      reason = parsed.data.reason;
    }

    const db = await getDb();
    const requestsCol = await getSupporterRequestsCollection(db);
    const req = await requestsCol.findOne({ _id: new ObjectId(id) });
    if (!req) {
      return errorResponse(404, "Request not found.");
    }
    if (req.status !== "pending") {
      return errorResponse(409, "Request has already been decided.");
    }

    const requester = await usersCollection(db).findOne(
      { _id: req.userId },
      { projection: { username: 1 } }
    );

    const now = new Date();
    const claim = await requestsCol.updateOne(
      { _id: req._id, status: "pending" },
      {
        $set: {
          status: "rejected",
          decidedAt: now,
          decidedBy: new ObjectId(moderator.userId),
          ...(reason ? { rejectionReason: reason } : {}),
        },
      }
    );
    if (claim.modifiedCount === 0) {
      return errorResponse(409, "Request has already been decided.");
    }

    const summary =
      req.kind === "wall-name"
        ? `"${req.proposedName ?? ""}"`
        : `"${req.currentNppName ?? ""}" to "${req.proposedNppName ?? ""}"`;

    await createModAuditLog({
      moderatorId: moderator.userId,
      moderatorName: moderator.username,
      action: "reject_supporter_request",
      targetUserId: req.userId.toString(),
      targetUsername: requester?.username,
      details: `Rejected ${req.kind} request: ${summary}${reason ? ` Reason: ${reason}` : ""}`,
    });

    await notifySubmitterOfSupporterDecision({
      submitterId: req.userId,
      kind: req.kind,
      decision: "rejected",
      summary,
      reason,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
