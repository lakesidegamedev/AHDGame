import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationCeoVotesCollection } from "@/lib/db/repositories/corporationCeoVotes";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/ceo/decline
 * Decline the CEO offer. Position remains vacant. User must be the pending CEO candidate.
 */
export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/ceo/decline:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    if (!corporation.pendingCeoCharacterId) {
      return errorResponse(400, "No CEO offer is pending for this corporation");
    }

    const myChar = auth.user.character;

    // Verify this user is the one being offered the position
    if (corporation.pendingCeoCharacterId.toString() !== myChar._id.toString()) {
      return errorResponse(403, "You have not been offered the CEO position");
    }

    // Clear pending offer.
    // Only mark the seat vacant if it was already vacant before the offer.
    // If the current CEO declines a re-election offer, the seat stays filled.
    const wasAlreadyVacant = corporation.ceoVacant === true;
    await corporationCeoVotesCollection(db).deleteMany({ corporationId: corporation._id });
    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      {
        $set: {
          ...(wasAlreadyVacant ? { ceoVacant: true } : {}),
          ceoDeclinedCandidateId: myChar._id,
          updatedAt: new Date(),
        },
        $unset: { pendingCeoCharacterId: "", ceoVoteOpenedTurn: "" },
      }
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
