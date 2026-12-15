/**
 * In-memory rate limiter for API routes.
 * Per-IP limits. Works for single-instance deployments.
 * For serverless/multi-instance, consider @upstash/ratelimit + Redis.
 */
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api/errors";

const DEFAULT_WINDOW_MS = 60_000; // 1 minute
const DEFAULT_MAX_REQUESTS = 100;

interface Entry {
  count: number;
  resetAt: number;
}

/**
 * Result of a rate-limit check. `ok`/`retryAfter` are preserved for backward
 * compatibility with existing callers; `limit`/`remaining`/`resetAt` power the
 * `X-RateLimit-*` response headers.
 */
export interface RateLimitResult {
  ok: boolean;
  /** Max requests allowed in the window. */
  limit: number;
  /** Requests remaining in the current window (0 when over limit). */
  remaining: number;
  /** Epoch milliseconds at which the current window resets. */
  resetAt: number;
  /** Seconds until reset. Present (and meaningful) when `ok` is false. */
  retryAfter?: number;
}

const store = new Map<string, Entry>();
const MAX_ENTRIES = 10_000;
const EXPIRY_SWEEP_BATCH = 16;
let expiryScan = store.entries();

function prune(now: number) {
  for (let scanned = 0; scanned < EXPIRY_SWEEP_BATCH; scanned++) {
    const next = expiryScan.next();
    if (next.done) {
      expiryScan = store.entries();
      break;
    }
    const [key, entry] = next.value;
    if (entry.resetAt < now) store.delete(key);
  }
}

/**
 * Check if the identifier is over the rate limit.
 * @param identifier - Usually client IP
 * @param maxRequests - Max requests per window (default 100)
 * @param windowMs - Window in ms (default 60_000)
 * @returns { ok: true } or { ok: false, retryAfter: seconds }
 */
export function checkRateLimit(
  identifier: string,
  maxRequests = DEFAULT_MAX_REQUESTS,
  windowMs = DEFAULT_WINDOW_MS
): RateLimitResult {
  if (!identifier || identifier === "unknown") {
    // Unknown IPs share a single bucket to keep the quota enforceable.
    identifier = "__unknown_ip__";
  }

  const now = Date.now();
  prune(now);

  let entry = store.get(identifier);
  // Map order keeps recent quotas when a new key needs room.
  store.delete(identifier);
  if (!entry || entry.resetAt < now) {
    if (store.size >= MAX_ENTRIES) {
      const oldest = store.keys().next();
      if (!oldest.done) store.delete(oldest.value);
    }
    entry = { count: 0, resetAt: now + windowMs };
  }
  store.set(identifier, entry);

  entry.count++;
  const remaining = Math.max(0, maxRequests - entry.count);
  if (entry.count > maxRequests) {
    return {
      ok: false,
      limit: maxRequests,
      remaining: 0,
      resetAt: entry.resetAt,
      retryAfter: Math.ceil((entry.resetAt - now) / 1000),
    };
  }
  return { ok: true, limit: maxRequests, remaining, resetAt: entry.resetAt };
}

/**
 * Build the standard `X-RateLimit-*` headers from a {@link RateLimitResult}
 * (or any object carrying limit/remaining/resetAt). Attach to successful
 * responses so integrators can see their remaining quota before hitting 429.
 * `X-RateLimit-Reset` is expressed in epoch seconds (Unix), the common convention.
 */
export function rateLimitHeaders(meta: {
  limit: number;
  remaining: number;
  resetAt: number;
}): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(meta.limit),
    "X-RateLimit-Remaining": String(meta.remaining),
    "X-RateLimit-Reset": String(Math.ceil(meta.resetAt / 1000)),
  };
}

/**
 * Build the standard 429 Too Many Requests response.
 * Always paired with a failed checkRateLimit() call.
 *
 * Usage:
 *   if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
 */
export function rateLimitResponse(
  retryAfter?: number,
  message?: string,
  meta?: { limit: number; remaining: number; resetAt: number }
): NextResponse {
  const sec = retryAfter ?? 60;
  const headers: Record<string, string> = { "Retry-After": String(sec) };
  if (meta) Object.assign(headers, rateLimitHeaders(meta));
  return errorResponse(
    429,
    message ?? "You’re sending requests too quickly. Please wait a moment and try again.",
    { code: "rate_limited", extra: { retryAfterSeconds: sec }, headers }
  );
}

/** Stricter limit for auth endpoints (login, register) to mitigate brute force. */
export const AUTH_LIMITS = { maxRequests: 10, windowMs: 60_000 };

/** Limit for feedback (bug/suggestion) to prevent spam. */
export const FEEDBACK_LIMITS = { maxRequests: 5, windowMs: 60_000 };

/** Wiki page issue reports: a handful per IP per minute. */
export const WIKI_REPORT_LIMITS = { maxRequests: 5, windowMs: 60_000 };

/** Player suggestion submissions — one per 30 minutes per user or IP. */
export const SUGGESTION_SUBMIT_LIMITS = { maxRequests: 1, windowMs: 30 * 60 * 1000 };

/** Limit for congress actions (propose, vote, cosponsor, uncosponsor, withdraw, presidential_action) per user. */
export const CONGRESS_LIMITS = { maxRequests: 30, windowMs: 60_000 };

/** Limit for election actions (enter, withdraw, vote) per user. */
export const ELECTION_LIMITS = { maxRequests: 20, windowMs: 60_000 };

/**
 * Repeatable campaign actions (travel, state attacks, surges). Action points
 * and money already bound how much a player can do; this only stops runaway
 * scripts. Entering, withdrawing and voting stay on ELECTION_LIMITS.
 */
export const CAMPAIGN_ACTION_LIMITS = { maxRequests: 60, windowMs: 60_000 };

/**
 * Party NPP management (national and state panels share one counter). Each
 * stat button is one request and party managers click through dozens of NPPs
 * a turn, while NPP action points are the real cap.
 */
export const NPP_MANAGEMENT_LIMITS = { maxRequests: 120, windowMs: 60_000 };

/** Limit for savings wallet mutations (open, deposit, withdraw) per user. */
export const SAVINGS_WALLET_LIMITS = { maxRequests: 30, windowMs: 60_000 };

/** Limit for Discord bot read endpoints (elections, party, leaderboard, etc.) — global per endpoint. */
export const BOT_READ_LIMITS = { maxRequests: 60, windowMs: 60_000 };

/** Limit for Discord bot financial read endpoints (bonds, financials, stock-chart). */
export const BOT_FINANCIAL_LIMITS = { maxRequests: 30, windowMs: 60_000 };

/** Discord casino: per-player cap, plus a ceiling across every player. */
export const BOT_CASINO_LIMITS = { maxRequests: 30, globalMaxRequests: 600, windowMs: 60_000 };

/** First-party page-view ingest — generous per-IP cap for SPA navigations. */
export const ANALYTICS_PAGE_VIEW_LIMITS = { maxRequests: 200, windowMs: 60_000 };

/**
 * Player ad view velocity — one page load shows at most one ad, so 60/min per
 * viewer is generous for real browsing and fatal for POST-loop inflation.
 */
export const PLAYER_AD_VIEW_LIMITS = { maxRequests: 60, windowMs: 60_000 };

/**
 * Player ad impression idempotency window — one counted view per ad per viewer
 * per hour. Repeat POSTs (StrictMode double-fire, refresh, inflation loops)
 * return success without incrementing.
 */
export const PLAYER_AD_IMPRESSION_WINDOW_MS = 60 * 60 * 1000;
