import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getPlayerBannerAdsCollection } from "@/lib/db/collections/playerBannerAds";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getAuthUser } from "@/lib/auth";
import {
  PLAYER_AD_IMPRESSION_WINDOW_MS,
  PLAYER_AD_VIEW_LIMITS,
  rateLimitResponse,
} from "@/lib/api/rateLimit";
import { durableRateLimit, mongoRateLimit } from "@/lib/api/rateLimit.mongo";
import { clientIpFromRequest } from "@/lib/utils/network";

/** Per-step DB timeout budget so Mongo pool contention never triggers a 524. */
const PLAYER_AD_VIEW_DB_TIMEOUT_MS = 2_000;

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
    work.catch(() => undefined);
  });
}

// POST /api/player-ads/[id]/view — records one counted impression of an ad.
//
// Public endpoint (anonymous page views are legitimate impressions), guarded
// by two layered gates so rotation cannot be gamed by looping POSTs:
//
// - Velocity: durable per-viewer cap across all ad ids. Bounds tight loops.
// - Impression idempotency: one counted view per ad per viewer per window.
//   Repeats return success without incrementing, so inflating a rival ad
//   collapses to 1/hour per identity while legitimate display is unchanged.
//
// The viewer identity is the authenticated user when a session exists, else
// the client IP. Authenticated viewers cannot reset the gates by rotating IPs.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid ad ID.");
    }

    const authUser = await getAuthUser().catch(() => null);
    const viewerKey = authUser?.userId
      ? `user:${authUser.userId}`
      : `ip:${clientIpFromRequest(req)}`;

    const velocity = await durableRateLimit(
      `player-ad-view:${viewerKey}`,
      PLAYER_AD_VIEW_LIMITS.maxRequests,
      PLAYER_AD_VIEW_LIMITS.windowMs,
      { maxTimeMS: PLAYER_AD_VIEW_DB_TIMEOUT_MS }
    );
    if (!velocity.ok) return rateLimitResponse(velocity.retryAfter, undefined, velocity);

    let counted = true;
    try {
      const impression = await mongoRateLimit(
        `player-ad-view-imp:${id}:${viewerKey}`,
        1,
        PLAYER_AD_IMPRESSION_WINDOW_MS,
        { maxTimeMS: PLAYER_AD_VIEW_DB_TIMEOUT_MS }
      );
      counted = impression.ok;
    } catch {
      // Preserve ad display availability, but fail closed for counting. An
      // unavailable or stalled dedupe store must not reopen unbounded gaming.
      counted = false;
    }
    if (!counted) return NextResponse.json({ success: true, counted: false });

    try {
      await withTimeout(
        (async () => {
          const ads = await getPlayerBannerAdsCollection();
          await ads.updateOne(
            { _id: new ObjectId(id), isActive: true },
            { $inc: { viewCount: 1 } },
            { maxTimeMS: PLAYER_AD_VIEW_DB_TIMEOUT_MS }
          );
        })(),
        PLAYER_AD_VIEW_DB_TIMEOUT_MS
      );
    } catch {
      // Preserve ad display if the counter write stalls under pool contention.
      return NextResponse.json({ success: true, counted: false });
    }

    return NextResponse.json({ success: true, counted: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
