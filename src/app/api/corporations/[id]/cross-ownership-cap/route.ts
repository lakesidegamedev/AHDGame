import { isMarketStakeReviewEligibleTarget } from "@/lib/countries/us/rules/marketStakeReview";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { assertHorizontalCrossOwnershipAllowed } from "@/lib/mechanicalLaws/guards";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { loadCrossOwnershipReviewSummary } from "@/lib/corporations/mergerReview/crossOwnership";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/corporations/[id]/cross-ownership-cap
 * Advisory read-only preview of whether the caller's corporation would hit a
 * horizontal cross-ownership cap (10% dominant cap or Competition Act L3/L4
 * cap) when buying shares in target `[id]` on the open market.
 */
async function handleGET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation: target } = resolved;

    const userId = new ObjectId(auth.user.userId);
    const character = await charactersCollection(db).findOne(
      { userId },
      { projection: { _id: 1 } }
    );
    if (!character) return NextResponse.json({ capped: false });

    const buyer = await corporationsCollection(db).findOne(
      { ceoId: character._id },
      {
        projection: {
          _id: 1,
          countryId: 1,
          shareholders: 1,
          totalShares: 1,
          superShareMultiplier: 1,
          subsidiaryFormalizedAtTurn: 1,
        },
      }
    );
    if (!buyer || buyer._id.equals(target._id)) {
      return NextResponse.json({ capped: false });
    }

    const total = target.totalShares ?? 0;
    if (!(total > 0)) return NextResponse.json({ capped: false });
    // Probe whether a full-cap-exceeding purchase would trigger a horizontal cap.
    const rejection = await assertHorizontalCrossOwnershipAllowed(db, buyer, target, total);
    if (!rejection) return NextResponse.json({ capped: false });

    const review = rejection.horizontal
      ? await loadCrossOwnershipReviewSummary(db, {
          buyerId: buyer._id,
          target,
          basis: rejection.horizontal,
        })
      : null;

    return NextResponse.json({
      capped: true,
      message: rejection.error,
      reviewAvailable: isMarketStakeReviewEligibleTarget(target),
      ...(review ? { review } : {}),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
