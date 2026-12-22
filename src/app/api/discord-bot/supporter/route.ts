import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { checkRateLimit, rateLimitResponse, BOT_FINANCIAL_LIMITS } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { applyBotSupporterUpdate } from "@/lib/patreon/botSupporter";

const schema = z
  .object({
    discordId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    tier: z.enum(["regular", "plus", "plus-plus"], {
      message: "tier must be 'regular', 'plus', or 'plus-plus'",
    }),
  })
  .refine((data) => !!data.discordId || !!data.name, {
    message: "Must provide discordId or name",
  });

// POST /api/discord-bot/supporter - Grant or update supporter status for a player.
// Body: { discordId?: string, name?: string, tier: "regular" | "plus" | "plus-plus" }
// Auth: requireBotToken (private key only)
// Errors: 400, 401, 404
export async function POST(request: Request) {
  try {
    if (!requireBotToken(request, false)) {
      return errorResponse(401, "Unauthorized");
    }

    const rateLimit = checkRateLimit(
      "discord-bot:supporter-write",
      BOT_FINANCIAL_LIMITS.maxRequests,
      BOT_FINANCIAL_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { discordId, name, tier } = parsed.data;
    const patreonTier =
      tier === "plus-plus"
        ? "supporter-plus-plus"
        : tier === "plus"
          ? "supporter-plus"
          : "supporter";

    const db = await getDb();
    return await applyBotSupporterUpdate(
      db,
      { discordId, name },
      {
        tier: patreonTier,
        expiresAt: null,
        adsDisabledDefault: true,
        provider: "bot",
        logDetails: `Set supporter tier to ${tier} via /supporter command.`,
        responseTier: tier,
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
