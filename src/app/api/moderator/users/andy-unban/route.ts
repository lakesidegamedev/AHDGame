import { NextResponse } from "next/server";
import { z } from "zod";
import { clearAccountBan } from "@/lib/account/clearAccountBan";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { timingSafeCompare } from "@/lib/api/timingSafeCompare";
import { parseJsonBody } from "@/lib/api/validate";
import { authMigrationFenceAbsentFilter } from "@/lib/auth/sourceFence";
import { servicesConfig } from "@/lib/config/services";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { createModAuditLog } from "@/lib/modAuditLog";
import { getDb } from "@/lib/mongodb";
import { canCallTier, resolveStaffRole } from "@/lib/staff/rules";

const requestLifetimeMs = 5 * 60 * 1000;
const snowflake = z.string().regex(/^\d{17,22}$/);
const unbanRequest = z
  .object({
    actorDiscordId: snowflake,
    messageId: snowflake,
    requestedAt: z.string().datetime(),
    targets: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
  })
  .strict();

function exactName(value: string) {
  return new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
}

// POST /api/moderator/users/andy-unban — Lift bans requested by a linked moderator in Discord.
// Auth: dedicated Andy scope and current moderator account.
// Errors: 400, 403
export async function POST(request: Request) {
  try {
    const secret = servicesConfig.andyUnbanToken();
    const token = request.headers.get("authorization");
    if (
      !secret ||
      !token ||
      !/^Bearer [0-9a-f]{64}$/.test(token) ||
      !timingSafeCompare(token, `Bearer ${secret}`)
    ) {
      return errorResponse(403, "Andy moderation authorization required");
    }
    const parsed = await parseJsonBody(request, unbanRequest);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { actorDiscordId, messageId, requestedAt, targets } = parsed.data;
    const requested = new Date(requestedAt);
    const age = Date.now() - requested.getTime();
    if (age < 0 || age > requestLifetimeMs) {
      return errorResponse(400, "A recent Discord unban request is required");
    }

    const db = await getDb();
    const users = usersCollection(db);
    const actors = await users
      .find(
        { discordId: actorDiscordId, ...authMigrationFenceAbsentFilter() },
        { projection: { role: 1, isAdmin: 1, isBanned: 1, username: 1 } }
      )
      .limit(2)
      .toArray();
    const [actor] = actors;
    if (
      actors.length !== 1 ||
      actor.isBanned ||
      !canCallTier(resolveStaffRole(actor), "moderator", "POST")
    ) {
      return errorResponse(403, "Link your Discord account to an active game moderator account");
    }

    const results = [];
    for (const target of new Set(targets)) {
      const name = exactName(target);
      const characters = await charactersCollection(db)
        .find({ name }, { projection: { _id: 1, userId: 1 } })
        .toArray();
      const matches = await users
        .find(
          {
            $or: [
              { username: target.toLowerCase() },
              { activeCharacterId: { $in: characters.map((row) => row._id) } },
              {
                _id: { $in: characters.map((row) => row.userId) },
                activeCharacterId: { $exists: false },
              },
            ],
          },
          { projection: { username: 1, role: 1, isAdmin: 1, isBanned: 1 } }
        )
        .limit(2)
        .toArray();
      if (matches.length !== 1) {
        results.push({ target, state: matches.length > 1 ? "ambiguous" : "not_found" });
        continue;
      }
      const [player] = matches;
      if (player._id.equals(actor._id) || resolveStaffRole(player) === "admin") {
        results.push({ target, state: "protected" });
        continue;
      }
      if (!player.isBanned) {
        results.push({ target, state: "already_unbanned" });
        continue;
      }
      if (!(await clearAccountBan(db, player._id, requested))) {
        results.push({ target, state: "ban_changed" });
        continue;
      }
      await createModAuditLog({
        moderatorId: actor._id.toHexString(),
        moderatorName: actor.username,
        action: "unban_user",
        targetUserId: player._id.toHexString(),
        targetUsername: player.username,
        details: `Andy Discord request ${messageId}`,
      });
      const readback = await users.findOne({ _id: player._id }, { projection: { isBanned: 1 } });
      results.push({ target, state: readback?.isBanned === false ? "unbanned" : "ban_changed" });
    }
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
