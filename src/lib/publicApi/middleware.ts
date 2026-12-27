import type { NextResponse } from "next/server";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { validateUserApiKey } from "@/lib/api/userApiAuth";
import { rateLimitResponse, rateLimitHeaders, BOT_READ_LIMITS } from "@/lib/api/rateLimit";
import { durableRateLimit } from "@/lib/api/rateLimit.mongo";
import { logApiAccess } from "@/lib/api/accessLog";
import { publicApiMaxRequests, resolvePublicApiTier } from "./tierLimits";
import { publicError } from "./errors";

// Public API responses are read-only game state, safe to cache at the edge.
// Turn cadence is 1 hour; 30s s-maxage keeps CDN responses fresh enough for
// bots/dashboards without meaningful staleness. stale-while-revalidate gives
// a 60s grace window so origin spikes do not cause visible gaps.
// Omit no-transform so Cloudflare compresses JSON with gzip/Brotli; the edge
// compression rule excludes zstd for Android WebView compatibility.
const PUBLIC_API_CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
} as const;

/**
 * Outcome of {@link publicApiGuard}.
 * - `{ ok: false, response }` — return `response` immediately (401 or 429).
 * - `{ ok: true, headers }` — proceed, and spread `headers` onto the success
 *   response so it carries `X-RateLimit-*`.
 */
export type PublicApiGuardResult =
  { ok: false; response: NextResponse } | { ok: true; headers: Record<string, string> };

/**
 * Rejection responses carry no cache headers from their builders; stamp
 * `no-store` so a "cache everything" edge rule can never replay an auth or
 * rate-limit failure to a caller whose credentials were never evaluated.
 */
function uncacheable(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Call at the top of every public API route handler.
 *
 * Accepts either:
 * - X-API-Key header with a valid user API key (public or private scope)
 * - X-Bot-Token header with the server's PUBLIC_BOT_API_KEY or DISCORD_BOT_API_KEY
 *
 * User keys are charged against a per-owner allowance that scales with the
 * owner's active supporter tier (see {@link publicApiMaxRequests}). The bot
 * token is a server-wide credential, so it keeps the flat base allowance.
 *
 * On success returns the `X-RateLimit-*` headers to attach to the response.
 */
export async function publicApiGuard(
  request: Request,
  bucket: string
): Promise<PublicApiGuardResult> {
  // Try user API key first (X-API-Key header)
  const userKeyResult = await validateUserApiKey(request);
  if (userKeyResult.valid) {
    const supporterTier = await resolvePublicApiTier(userKeyResult.ownerUserId);
    const rl = await durableRateLimit(
      `user-api:${bucket}:${userKeyResult.ownerUserId}`,
      publicApiMaxRequests(supporterTier),
      BOT_READ_LIMITS.windowMs
    );
    logApiAccess(request, {
      bucket,
      authType: "user-key",
      userId: userKeyResult.ownerUserId,
      keyId: userKeyResult.keyId,
      status: rl.ok ? 200 : 429,
    });
    if (!rl.ok) {
      return { ok: false, response: uncacheable(rateLimitResponse(rl.retryAfter, undefined, rl)) };
    }
    return { ok: true, headers: { ...rateLimitHeaders(rl), ...PUBLIC_API_CACHE_HEADERS } };
  }

  // Fall back to existing bot token auth (X-Bot-Token header)
  if (!requireBotToken(request)) {
    return {
      ok: false,
      response: uncacheable(
        publicError(
          "UNAUTHORIZED",
          "Invalid or missing API key. Use X-API-Key or X-Bot-Token header.",
          401
        )
      ),
    };
  }
  const rl = await durableRateLimit(
    `public:v1:${bucket}`,
    BOT_READ_LIMITS.maxRequests,
    BOT_READ_LIMITS.windowMs
  );
  logApiAccess(request, { bucket, authType: "bot-token", status: rl.ok ? 200 : 429 });
  if (!rl.ok) {
    return { ok: false, response: uncacheable(rateLimitResponse(rl.retryAfter, undefined, rl)) };
  }
  return { ok: true, headers: { ...rateLimitHeaders(rl), ...PUBLIC_API_CACHE_HEADERS } };
}
