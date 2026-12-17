import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { logger } from "@/lib/observability/logger";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import {
  corporationQueryFromParamId,
  resolveCorporation,
  requireCeo,
} from "@/lib/api/corporations/resolveQuery";
import { getGameState } from "@/lib/gameState";
import { isTurnProcessingNow } from "@/lib/turn/processingLock";
import type { AcquisitionOffer } from "@/lib/db/types/acquisitionOffer";
import {
  proposeAcquisitionOffer,
  acceptAcquisitionOffer,
  resumeStrandedAcceptedOffers,
  resolveAcquisitionOfferStatus,
  listDealsForCorp,
} from "@/lib/corporations/commands/acquisitions/acquisitionOffers";
import {
  proposeSubsidiarySaleOffer,
  quoteSubsidiarySaleFloor,
} from "@/lib/corporations/commands/acquisitions/subsidiarySaleOffer";
import { isSellerInitiatedOffer } from "@/lib/corporations/commands/acquisitions/rules/subsidiarySale";
import { createNotification } from "@/lib/notifications";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const dealsBodySchema = z.object({
  action: z.string().optional(),
  targetCorporationId: z.string().optional(),
  buyerCorporationId: z.string().optional(),
  priceAnchor: z.number().optional(),
  /** Buyer-initiated offers default to merge; buyer chooses on accept for subsidiary sales. */
  outcome: z.enum(["merge", "subsidiary"]).optional(),
  offerId: z.string().optional(),
});

/** GET — pending incoming/outgoing deals for a corp, or a subsidiary sale price-floor quote. */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const ceoCheck = requireCeo(resolved.corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const quoteTargetParam = new URL(request.url).searchParams.get("quoteTarget");
    if (quoteTargetParam) {
      const targetQuery = corporationQueryFromParamId(quoteTargetParam);
      if (!targetQuery) return errorResponse(400, "Invalid subsidiary corporation");
      const targetRef = await corporationsCollection(db).findOne(targetQuery, {
        projection: { _id: 1 },
      });
      if (!targetRef) return errorResponse(404, "Subsidiary corporation not found");
      const quote = await quoteSubsidiarySaleFloor(db, {
        sellerId: resolved.corporation._id,
        targetId: targetRef._id,
      });
      if (!quote.ok) return errorResponse(quote.status, quote.error);
      return NextResponse.json({
        targetId: quote.targetId,
        targetName: quote.targetName,
        valuationAnchor: quote.valuationAnchor,
        minimumPriceAnchor: quote.minimumPriceAnchor,
      });
    }

    const deals = await listDealsForCorp(db, resolved.corporation._id);
    return NextResponse.json({ enabled: true, ...deals });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** POST — dispatch a deal action against a corp the viewer runs (`id` = their corp). */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`deals:${auth.user.userId}`, 10, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const myCorp = resolved.corporation;
    const ceoCheck = requireCeo(myCorp, auth.user);
    if (ceoCheck) return ceoCheck;

    const parsed = await parseJsonBody(request, dealsBodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const body = parsed.data;
    const gameState = await getGameState();
    const currentTurn = gameState?.currentTurn ?? 0;
    if (gameState && isTurnProcessingNow(gameState)) {
      return errorResponse(409, "The game is processing this turn. Try again shortly.");
    }
    // Finish any buyout a dead process left half settled before acting on deals.
    await resumeStrandedAcceptedOffers(db, currentTurn).catch((err) =>
      logger.error("corporationDeals", "stranded acquisition offer recovery failed", err)
    );

    if (body.action === "propose") {
      const targetQuery = corporationQueryFromParamId(body.targetCorporationId ?? "");
      if (!targetQuery) return errorResponse(400, "Invalid target corporation");
      // The command reloads the target before checking control and valuation.
      const target = await corporationsCollection(db).findOne(targetQuery, {
        projection: { _id: 1, countryOwnerId: 1, ownershipState: 1 },
      });
      if (!target) return errorResponse(404, "Target corporation not found");

      const result = await proposeAcquisitionOffer(db, {
        acquirer: myCorp,
        target,
        priceAnchor: Number(body.priceAnchor),
        proposerCharacterId: myCorp.ceoId,
        proposerUserId: auth.user.userId ? new ObjectId(auth.user.userId) : undefined,
        currentTurn,
        outcome: body.outcome,
      });
      if (!result.ok) {
        return errorResponse(result.status, result.error, {
          details:
            result.minimumPriceAnchor === undefined
              ? undefined
              : { minimumPriceAnchor: result.minimumPriceAnchor },
        });
      }
      if (result.autoAccepted) {
        return NextResponse.json({
          ok: true,
          offerId: result.offerId.toString(),
          autoAccepted: true,
          sectorsMoved: result.sectorsMoved,
          acquirerName: result.acquirerName,
          targetName: result.targetName,
          outcome: result.outcome ?? "merge",
        });
      }
      return NextResponse.json({ ok: true, offerId: result.offerId.toString() });
    }

    if (body.action === "sell_subsidiary") {
      const targetQuery = corporationQueryFromParamId(body.targetCorporationId ?? "");
      if (!targetQuery) return errorResponse(400, "Invalid subsidiary corporation");
      const buyerQuery = corporationQueryFromParamId(body.buyerCorporationId ?? "");
      if (!buyerQuery) return errorResponse(400, "Invalid buyer corporation");
      const [target, buyer] = await Promise.all([
        corporationsCollection(db).findOne(targetQuery, { projection: { _id: 1 } }),
        corporationsCollection(db).findOne(buyerQuery, { projection: { _id: 1 } }),
      ]);
      if (!target) return errorResponse(404, "Subsidiary corporation not found");
      if (!buyer) return errorResponse(404, "Buyer corporation not found");

      const result = await proposeSubsidiarySaleOffer(db, {
        seller: myCorp,
        targetId: target._id,
        buyerId: buyer._id,
        priceAnchor: Number(body.priceAnchor),
        proposerCharacterId: myCorp.ceoId,
        proposerUserId: auth.user.userId ? new ObjectId(auth.user.userId) : undefined,
        currentTurn,
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      return NextResponse.json({
        ok: true,
        offerId: result.offerId.toString(),
        targetValuationAnchor: result.targetValuationAnchor,
        targetName: result.targetName,
        buyerName: result.buyerName,
      });
    }

    if (body.action === "accept" || body.action === "reject" || body.action === "withdraw") {
      if (!body.offerId || !ObjectId.isValid(body.offerId))
        return errorResponse(400, "Invalid offer id");
      const offer = await acquisitionOffersCollection<AcquisitionOffer>(db).findOne({
        _id: new ObjectId(body.offerId),
      });
      if (!offer) return errorResponse(404, "Offer not found");
      const sellerInitiated = isSellerInitiatedOffer(offer);

      if (body.action === "withdraw") {
        const canWithdraw = sellerInitiated
          ? Boolean(offer.sellerCorporationId?.equals(myCorp._id))
          : offer.acquirerCorporationId.equals(myCorp._id);
        if (!canWithdraw) return errorResponse(403, "Only the offering corporation can withdraw");
        const r = await resolveAcquisitionOfferStatus(db, offer, "withdrawn", currentTurn);
        return r.ok ? NextResponse.json({ ok: true }) : errorResponse(r.status, r.error);
      }

      // Buyer decides seller-initiated subsidiary sales; target decides buyer-initiated offers.
      const canRespond = sellerInitiated
        ? offer.acquirerCorporationId.equals(myCorp._id)
        : offer.targetCorporationId.equals(myCorp._id);
      if (!canRespond)
        return errorResponse(
          403,
          sellerInitiated
            ? "Only the buyer corporation can respond to this subsidiary sale offer"
            : "Only the target corporation can respond"
        );

      if (body.action === "reject") {
        const r = await resolveAcquisitionOfferStatus(db, offer, "rejected", currentTurn);
        if (!r.ok) return errorResponse(r.status, r.error);
        if (sellerInitiated && offer.sellerCorporationId) {
          const [sellerDoc, targetDoc] = await Promise.all([
            corporationsCollection(db).findOne(
              { _id: offer.sellerCorporationId },
              { projection: { userId: 1 } }
            ),
            corporationsCollection(db).findOne(
              { _id: offer.targetCorporationId },
              { projection: { name: 1 } }
            ),
          ]);
          if (sellerDoc?.userId) {
            void createNotification({
              userId: sellerDoc.userId,
              type: "corp_vote_opened",
              title: "Subsidiary sale offer declined",
              message: `${myCorp.name} declined your offer to sell ${targetDoc?.name ?? "your subsidiary"}.`,
              metadata: {
                acquisitionOfferId: offer._id.toHexString(),
                corporationId: offer.sellerCorporationId.toHexString(),
                targetCorporationId: offer.targetCorporationId.toHexString(),
              },
            });
          }
        }
        return NextResponse.json({ ok: true });
      }

      const r = await acceptAcquisitionOffer(db, {
        offer,
        currentTurn,
        ...(sellerInitiated && body.outcome ? { outcome: body.outcome } : {}),
      });
      if (!r.ok) return errorResponse(r.status, r.error);
      return NextResponse.json({
        ok: true,
        acquired: true,
        sectorsMoved: r.sectorsMoved,
        acquirerName: r.acquirerName,
        targetName: r.targetName,
        outcome: r.outcome ?? "merge",
      });
    }

    return errorResponse(400, "Unknown deal action");
  } catch (error) {
    return handleRouteError(error);
  }
}
