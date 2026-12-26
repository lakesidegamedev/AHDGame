// POST /api/index-funds/[slug]/wind-up — the sponsor closes a fund it charters (A5).
// Auth: requireBasicAuth, CEO of the sponsoring corporation
// Errors: 400, 401, 403, 404, 409, 429

import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveFundBySlugOrId } from "@/lib/indexFunds/fundQueries";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { beginWindUp } from "@/lib/indexFunds/sponsorship/windUp";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { isCeoActor } from "@/lib/corporations/ceoActor";

interface RouteParams {
  params: Promise<{ slug: string }>;
}

export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`fund-windup:${auth.user.userId}`, 5, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { slug } = await params;
    const db = await getDb();
    // The fund pass writes each fund's status back from its own read; a wind-up
    // landing during the turn would be reverted to active.
    const turnGuard = await rejectDuringTurn(db);
    if (turnGuard) return turnGuard;
    const fund = await resolveFundBySlugOrId(db, slug);
    if (!fund) return errorResponse(404, "Fund not found");

    if (!fund.sponsorCorporationId)
      return errorResponse(400, "This is a system fund. It has no sponsor and cannot be wound up.");

    const sponsor = await corporationsCollection(db).findOne(
      { _id: fund.sponsorCorporationId },
      { projection: { userId: 1, ceoId: 1, ceoType: 1, ceoVacant: 1, caretakerCeo: 1 } }
    );
    if (!sponsor || !isCeoActor(sponsor, auth.user))
      return errorResponse(403, "Only the sponsoring corporation's CEO can wind up this fund.");

    const result = await beginWindUp(db, fund, await getCurrentTurn(db));
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({
      success: true,
      status: result.status,
      message:
        "Wind-up has begun. The fund will sell its holdings over the coming turns, pay every unit holder at the final value, and return what remains of the seed capital to the sponsor.",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
