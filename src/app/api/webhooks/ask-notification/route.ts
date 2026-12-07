import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAskToken } from "@/lib/api/requireAskToken";
import { BOT_READ_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { usersCollection } from "@/lib/db/repositories/users";

// POST /api/webhooks/ask-notification
// The Ask service (ask.lakesidegames.net) pushes player notifications here:
// question refunds, staff answer corrections, and player watches firing. Each
// event names its player by AHD userId or linked discordId.
//
// Auth: Authorization: Bearer $ASK_S2S_TOKEN (requireAskToken).
//
// Results are positional per event: { ok: true } delivered, or
// { error: "unknown_user" } when no account matches, which the sender treats
// as permanent and retires. Unknown users are expected and are not a
// batch-level error.
//
// Errors: 400, 401, 429.

const ASK_ORIGIN = "https://ask.lakesidegames.net";

const eventSchema = z
  .object({
    userId: z
      .string()
      .regex(/^[0-9a-f]{24}$/i)
      .optional(),
    discordId: z.string().min(1).max(64).optional(),
    kind: z.enum(["ask_refund", "ask_correction", "ask_watch"]),
    title: z.string().min(1).max(200),
    body: z.string().min(1).max(2000),
    url: z.string().max(300).optional(),
  })
  .refine((event) => event.userId || event.discordId, {
    message: "each event needs a userId or a discordId",
  });

const schema = z.object({ events: z.array(eventSchema).min(1).max(20) });

function askNotificationHref(value: string | undefined): string {
  if (!value) return ASK_ORIGIN;
  try {
    const url = new URL(value);
    if (url.origin === ASK_ORIGIN && !url.username && !url.password) return url.href;
  } catch {
    // Malformed links fall back to the Ask homepage.
  }
  return ASK_ORIGIN;
}

export async function POST(request: Request) {
  try {
    if (!requireAskToken(request)) {
      return errorResponse(401, "Unauthorized");
    }
    const rateLimit = checkRateLimit(
      "webhooks:ask-notification",
      BOT_READ_LIMITS.maxRequests,
      BOT_READ_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const users = usersCollection(db);
    const userIds = new Set<string>();
    const discordIds = new Set<string>();
    for (const { userId, discordId } of parsed.data.events) {
      if (userId) userIds.add(userId.toLowerCase());
      else if (discordId) discordIds.add(discordId);
    }
    const [usersById, usersByDiscord] = await Promise.all([
      userIds.size > 0
        ? users
            .find(
              { _id: { $in: [...userIds].map((id) => new ObjectId(id)) } },
              { projection: { _id: 1 } }
            )
            .toArray()
        : [],
      discordIds.size > 0
        ? users
            .find({ discordId: { $in: [...discordIds] } }, { projection: { _id: 1, discordId: 1 } })
            .toArray()
        : [],
    ]);
    const userById = new Map(usersById.map((user) => [String(user._id), user]));
    const userByDiscord = new Map<string, (typeof usersByDiscord)[number]>();
    for (const user of usersByDiscord) {
      if (user.discordId && !userByDiscord.has(user.discordId)) {
        userByDiscord.set(user.discordId, user);
      }
    }

    const results: Array<{ ok: true } | { error: "unknown_user" }> = [];
    const notifications: NotificationInput[] = [];
    for (const event of parsed.data.events) {
      const user = event.userId
        ? userById.get(event.userId.toLowerCase())
        : userByDiscord.get(event.discordId ?? "");
      if (!user) {
        results.push({ error: "unknown_user" });
        continue;
      }
      // Only the Ask site may be linked from these notifications.
      const href = askNotificationHref(event.url);
      notifications.push({
        userId: user._id,
        type: event.kind,
        title: event.title,
        message: event.body,
        metadata: { href, source: "ask" },
      });
      results.push({ ok: true });
    }

    if (notifications.length > 0) await createNotifications(notifications);

    return NextResponse.json({ results });
  } catch (error) {
    return handleRouteError(error);
  }
}
