import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import { resolveMergerAuthority } from "@/lib/corporations/mergerReview/authority";
import { decideMergerReview } from "@/lib/corporations/mergerReview/lifecycle";
import { getGameStateCore } from "@/lib/gameState";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const decideSchema = z.object({
  decision: z.enum(["cleared", "clearedWithRemedy", "blocked"]),
  note: z.string().trim().max(500).optional(),
});

/**
 * POST — the reviewing officeholder hands down a decision.
 *
 * Authorization is the SEAT, not the country: holding office in the reviewing
 * country is not enough, and neither is being a party to the deal. Only the
 * character currently seated in that country's competition seat can decide.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`merger-review:${auth.user.userId}`, 20, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid review id");

    const parsed = await parseJsonBody(request, decideSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const review = await mergerReviewsCollection<MergerReview>(db).findOne({
      _id: new ObjectId(id),
    });
    if (!review) return errorResponse(404, "Review not found");

    const gameState = await getGameStateCore(db);
    const authority = await resolveMergerAuthority(
      db,
      review.countryId,
      gameState?.currentYear ?? null
    );
    if (!authority?.holderCharacterId)
      return errorResponse(
        409,
        review.crossOwnership
          ? "This referral needs a player in the reviewing seat."
          : "The reviewing seat is vacant; this referral will resolve on its deadline."
      );

    const character = await charactersCollection(db).findOne(
      { userId: new ObjectId(auth.user.userId) },
      { projection: { _id: 1 } }
    );
    if (!character || !authority.holderCharacterId.equals(character._id))
      return errorResponse(403, `Only the ${authority.seatName} can decide this referral.`);

    if (review.crossOwnership) {
      const interested = await corporationsCollection(db).findOne(
        {
          _id: { $in: [review.acquirerCorporationId, review.targetCorporationId] },
          $or: [{ ceoId: character._id }, { userId: new ObjectId(auth.user.userId) }],
        },
        { projection: { _id: 1 } }
      );
      if (interested)
        return errorResponse(403, "You cannot decide a share-stake review for a company you run.");
    }

    const currentTurn = await getCurrentTurn(db);
    const result = await decideMergerReview(db, {
      review,
      decision: parsed.data.decision,
      currentTurn,
      decidedByCharacterId: character._id,
      ...(parsed.data.note ? { decisionNote: parsed.data.note } : {}),
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({
      success: true,
      status: result.review.status,
      remedySectorType: result.review.remedySectorType ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
