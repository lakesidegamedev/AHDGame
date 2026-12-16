import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { createNotification } from "@/lib/notifications";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { openCeoTenure } from "@/lib/corporations/ceoHistory";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { holdsAnyBondsInCorp } from "@/lib/bonds/ceoBondConflict";
import { characterCeoResidencyFailure } from "@/lib/corporations/ceoEligibilityRules";
import { ceoOusterCooldownRemaining } from "@/lib/corporations/board/ceoOusterRules";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationCeoVotesCollection } from "@/lib/db/repositories/corporationCeoVotes";
import { statesCollection } from "@/lib/db/repositories/states";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/ceo/accept
 * Accept the offered CEO position. User must be the pending CEO candidate.
 * User may only be CEO of one corporation at a time.
 */
export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/ceo/accept:${auth.user.userId}`,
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

    const currentTurn = await getCurrentTurn(db);
    const ousterCooldown = ceoOusterCooldownRemaining(
      corporation,
      myChar._id.toString(),
      currentTurn
    );
    if (ousterCooldown > 0) {
      return errorResponse(
        403,
        `The board removed you as CEO. You cannot return as CEO for ${ousterCooldown} more turns.`
      );
    }

    // Residency rule depends on ownership. A National Corporation is a
    // country-wide state instrument, so its CEO need only reside in the same
    // COUNTRY (any state). A private corp keeps the stricter HQ-state rule.
    const residencyFailure = characterCeoResidencyFailure(myChar, corporation, {
      countryWide: isStateOwned(corporation),
    });
    if (residencyFailure === "country") {
      if (isStateOwned(corporation)) {
        return errorResponse(
          400,
          "You must reside in this country to accept the National Corporation CEO position."
        );
      }
      return errorResponse(
        400,
        "You must be in the same country as this corporation to accept the CEO position."
      );
    }
    if (residencyFailure === "headquarters-state") {
      // Enforce CEO must reside in HQ state
      // Look up HQ state name for a friendly error message
      const hqState = await statesCollection(db).findOne(
        { _id: corporation.headquartersState },
        { projection: { name: 1 } }
      );
      const hqName = hqState?.name ?? corporation.headquartersState;
      return errorResponse(
        400,
        `You must reside in ${hqName} to accept the CEO position. Relocate to the headquarters state first.`
      );
    }

    // Enforce one CEO per character: check if this character is already CEO of another active corporation
    const existingCeo = await corporationsCollection(db).findOne(
      {
        ceoId: myChar._id,
        ceoVacant: { $ne: true },
        _id: { $ne: corporation._id },
      },
      { projection: { name: 1 } }
    );
    if (existingCeo) {
      return errorResponse(
        409,
        `You are already CEO of ${existingCeo.name}. You must resign from that position before accepting another.`
      );
    }

    // A creditor cannot also control the corp: block accepting the CEO seat
    // while holding any of this corporation's bonds. See the CEO ⊥ bondholder
    // invariant design.
    const bondConflict = await holdsAnyBondsInCorp(db, myChar._id, "characterId", corporation._id);
    if (bondConflict.holds) {
      return errorResponse(
        400,
        `You hold ${bondConflict.units.toLocaleString("en-US")} units of this corporation's bonds. Sell them before taking the CEO seat.`
      );
    }

    const now = new Date();

    // ceoType MUST be stamped: the seat may have been held by an NPP or
    // imperial character, and corporationDetail resolves the CEO from the
    // collection named by ceoType. A stale "npp" renders "CEO Vacant"
    // while a live character sits in ceoId. Caretaker records must die with
    // the handover, or a later dismissal restores the old human over the new.
    // Claimed on the offer still naming this character, so an accept that
    // lands after a withdrawal, re-offer or a parallel accept seats no one.
    const seated = await corporationsCollection(db).updateOne(
      { _id: corporation._id, pendingCeoCharacterId: myChar._id },
      {
        $set: {
          ceoId: myChar._id,
          ceoType: "character",
          userId: new ObjectId(auth.user.userId),
          ceoVacant: false,
          updatedAt: now,
        },
        $unset: {
          pendingCeoCharacterId: "",
          ceoVoteOpenedTurn: "",
          caretakerCeo: "",
          ceoInterim: "",
          ceoVacantSinceTurn: "",
        },
      }
    );
    if (seated.matchedCount === 0) {
      return errorResponse(409, "This CEO offer is no longer pending");
    }

    await corporationCeoVotesCollection(db).deleteMany({
      corporationId: corporation._id,
    });

    await openCeoTenure(db, corporation._id, {
      holderId: myChar._id,
      ceoType: "character",
      turn: currentTurn,
    });

    // Notify the new CEO
    await createNotification({
      userId: new ObjectId(auth.user.userId),
      type: "ceo_elected",
      title: "You are now CEO",
      message: `You have accepted the CEO position at ${corporation.name}. Welcome aboard!`,
      metadata: {
        corporationId: corporation._id.toString(),
        corporationSequentialId: corporation.sequentialId,
        corporationName: corporation.name,
      },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
