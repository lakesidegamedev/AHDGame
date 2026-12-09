import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireModerator } from "@/lib/api/requireModerator";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { withAuditedGrant } from "@/lib/audit/grants/recordGrant";
import { createModAuditLog } from "@/lib/modAuditLog";
import type { PatreonTier } from "@/lib/db/types/patreon";
import type { User } from "@/lib/db/types/user";
import { applyPatreonStatus } from "@/lib/patreon/service";
import { usersCollection } from "@/lib/db/repositories/users";

const bodySchema = z.object({
  userId: z.string().refine((value) => ObjectId.isValid(value), "Invalid user ID"),
  tier: z.enum(["supporter", "supporter-plus", "supporter-plus-plus"]).nullable(),
  expiresAt: z.string().datetime().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  patreonUserId: z.string().trim().min(1).max(100).optional(),
});

// POST /api/moderator/patreon/set-status — Set a user's Patreon tier.
// Auth: requireModerator
// Errors: 400, 403, 404
export async function POST(request: Request) {
  try {
    const auth = await requireModerator();
    if (!auth.ok) return auth.response;
    const { user: moderator } = auth;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { userId, tier, expiresAt, reason, patreonUserId } = parsed.data;
    const db = await getDb();
    const objectId = new ObjectId(userId);

    const user = await usersCollection(db).findOne({ _id: objectId });
    if (!user) {
      return errorResponse(404, "User not found");
    }

    if (user.role === "admin") {
      return errorResponse(403, "Cannot perform actions on admin accounts");
    }

    const expiresAtDate = tier === null ? new Date() : expiresAt ? new Date(expiresAt) : null;

    const apply = () =>
      applyPatreonStatus(db, {
        userId: objectId,
        tier: tier as PatreonTier,
        expiresAt: expiresAtDate,
        adsDisabledDefault: true,
        patreonUserId,
      });
    if (tier === null) {
      await apply();
    } else {
      await withAuditedGrant(
        db,
        {
          actorUserId: moderator.userId,
          recipients: [{ type: "user", id: userId, name: user.username }],
          kind: "access",
          item: `Patreon tier ${tier}`,
          reason: reason ?? "Control panel: Patreon tier set",
        },
        apply
      );
    }

    await createModAuditLog({
      moderatorId: moderator.userId,
      moderatorName: moderator.username,
      action: "set_patreon_status",
      targetUserId: userId,
      targetUsername: user.username,
      details:
        tier === null
          ? `Cleared Patreon status.${reason ? ` Reason: ${reason}` : ""}`
          : `Set Patreon tier to ${tier}${expiresAtDate ? ` until ${expiresAtDate.toISOString()}` : ""}.${reason ? ` Reason: ${reason}` : ""}`,
    });

    return NextResponse.json({
      success: true,
      userId,
      tier,
      expiresAt: expiresAtDate,
      patreonUserId: patreonUserId ?? user.patreonUserId ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
