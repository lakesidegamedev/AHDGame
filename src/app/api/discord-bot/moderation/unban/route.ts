import { NextResponse } from "next/server";
import { z } from "zod";
import { clearAccountBan } from "@/lib/account/clearAccountBan";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { parseJsonBody } from "@/lib/api/validate";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { createModAuditLog } from "@/lib/modAuditLog";
import { getDb } from "@/lib/mongodb";
import { canCallTier, resolveStaffRole } from "@/lib/staff/rules";

const requestLifetimeMs = 5 * 60 * 1000;
const snowflake = z
  .string()
  .min(17)
  .max(22)
  .refine((value) => [...value].every((character) => character >= "0" && character <= "9"), {
    message: "Expected a Discord ID",
  });
const unbanRequest = z
  .object({
    actorDiscordId: snowflake,
    messageId: snowflake,
    requestedAt: z.string().datetime(),
    targets: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
  })
  .strict();

// POST /api/discord-bot/moderation/unban — Lift bans requested by a linked moderator in Discord.
// Auth: requireBotToken with the andy-unban scope and a current moderator account.
// Errors: 400, 403
export async function POST(request: Request) {
  try {
    if (!requireBotToken(request, "andy-unban")) {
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
    // Andy verifies the current Discord member and staff role. This link supplies
    // the game account for permission checks and audit attribution.
    const actors = await users
      .find(
        { discordId: actorDiscordId },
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
      const characters = await charactersCollection(db)
        .find(
          { name: target },
          {
            projection: { _id: 1, userId: 1 },
            collation: {
              locale: "en",
              strength: 2,
              alternate: "shifted",
              maxVariable: "punct",
              normalization: true,
            },
          }
        )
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
