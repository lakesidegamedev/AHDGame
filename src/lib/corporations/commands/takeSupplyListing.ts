import { fenceNewSupplyAgreement } from "@/lib/corporations/supplyExchange/tradePolicyFence";
import { logger } from "@/lib/observability/logger";
import { controllerTransferBarrierError } from "./acquisitions/controllerTransferBarrier";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { withRecordedEconomicCommand } from "@/lib/api/withRecordedEconomicCommand";
import { afterCommit } from "@/lib/db/sessionDb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { supplyListingTakeSchema } from "@/lib/api/schemas/supplyListings";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { recordAudit } from "@/lib/audit/recordAudit";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import { SUPPLY_AGREEMENT_INDEXED_BAND } from "@/lib/corporations/supplyExchange/rules/contractPricing";

import { supplyAgreementRequiresState } from "@/lib/market/commodityMarketScope";
import {
  SupplyAgreementCommandError,
  makeOffer,
  responseForCommandError,
  validateCapacity,
} from "@/lib/corporations/commands/supplyAgreements";
import {
  checkSupplyAgreementReach,
  checkSupplyContractParties,
  requireSupplyExchangeAccess,
} from "@/lib/corporations/supplyExchange/guards";
import { notifySupplyAgreementEvent } from "@/lib/corporations/supplyExchange/notifications";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import { supplyListingsCollection } from "@/lib/db/repositories/supplyListings";

/** Below this the remainder of a listing is rounding dust and the take consumes it whole. */
const LISTING_DUST_UNITS = 1e-6;

/**
 * POST /api/corporations/[id]/supply-listings/take: take a standing offer.
 *
 * A listing is the publisher's standing consent, so taking it creates an ACTIVE
 * agreement directly. The taker names a volume up to what is left; the listing
 * is decremented with a compare-and-set on the volume this request read, so two
 * takers racing for the same units cannot both win them.
 */
export async function takeSupplyListing(request: Request, takerCorpId: string) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, supplyListingTakeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();

    return await withRecordedEconomicCommand(
      db,
      "supply-listing-take",
      auth.user.userId,
      parsed.data.requestId,
      { takerCorpId, ...parsed.data },
      async (db) => {
        const resolved = await resolveCorporation(db, takerCorpId);
        if (!resolved.ok) return resolved.response;
        const taker = resolved.corporation;
        const ceoCheck = requireCeo(taker, auth.user);
        if (ceoCheck) return ceoCheck;
        const gate = await requireSupplyExchangeAccess(db, auth.user.userId);
        if (gate) return gate;

        const listings = supplyListingsCollection(db);
        const turn = await getCurrentTurn(db);
        const transferRestriction = await controllerTransferBarrierError(
          db,
          taker,
          turn,
          new Date()
        );
        if (transferRestriction) return errorResponse(403, transferRestriction);

        const listing = await listings.findOne({ _id: parsed.data.listingId });
        if (!listing || listing.expiresAtTurn <= turn) {
          return errorResponse(404, "This offer is no longer available");
        }
        if (listing.corporationId.equals(taker._id)) {
          return errorResponse(400, "A corporation cannot take its own offer");
        }
        if (parsed.data.volume > listing.volumeCap) {
          return errorResponse(
            409,
            `Only ${Math.floor(listing.volumeCap * 100) / 100} units are left on this offer`
          );
        }
        if (supplyAgreementRequiresState(listing.commodity) && !listing.stateId) {
          return errorResponse(409, "This offer names no fulfillment state and cannot be taken");
        }
        if (!Number.isFinite(listing.pricePremium)) {
          return errorResponse(409, "This offer's price is not valid");
        }
        // A listing's percentage means market price plus or minus that share. A
        // stored legacy listing outside the band is clamped to its edge.
        const premium = Math.max(
          -SUPPLY_AGREEMENT_INDEXED_BAND,
          Math.min(SUPPLY_AGREEMENT_INDEXED_BAND, listing.pricePremium)
        );

        const publisher = await corporationsCollection(db).findOne({ _id: listing.corporationId });
        // The same staleness rule the board applies when listing: the offer binds
        // only while the CEO who posted it still runs the corporation.
        // AI listings carry no publishing user (the turn engine reposts them each
        // refresh), so the board shows them unconditionally and the take must too.
        if (
          !publisher ||
          (listing.aiListed !== true &&
            (publisher.ceoVacant || publisher.userId?.toString() !== listing.publishedByUserId))
        ) {
          return errorResponse(409, "This offer is no longer available");
        }

        const supplier = listing.side === "sell" ? publisher : taker;
        const buyer = listing.side === "sell" ? taker : publisher;
        const partiesError = await checkSupplyContractParties(db, {
          supplier,
          buyer,
          commodity: listing.commodity,
        });
        if (partiesError) return errorResponse(403, partiesError);
        const reachError = await checkSupplyAgreementReach(db, {
          buyer,
          commodity: listing.commodity,
          stateId: listing.stateId,
          readerIsBuyer: buyer._id.equals(taker._id),
        });
        if (reachError) return errorResponse(409, reachError);

        const remaining = listing.volumeCap - parsed.data.volume;
        const consumesListing = remaining < LISTING_DUST_UNITS;
        const volume = consumesListing ? listing.volumeCap : parsed.data.volume;

        let capacity: Awaited<ReturnType<typeof validateCapacity>>;
        try {
          capacity = await validateCapacity(db, supplier, {
            commodity: listing.commodity,
            stateId: listing.stateId,
            volumeCap: volume,
          });
        } catch (error) {
          if (error instanceof SupplyAgreementCommandError) {
            // The raw message addresses the supplier as "your corporation"; a buyer
            // taking a sell offer should not read it as their own shortfall.
            const message = supplier._id.equals(taker._id)
              ? error.message
              : "The seller cannot cover this volume right now.";
            return responseForCommandError(new SupplyAgreementCommandError(message));
          }
          throw error;
        }

        if (!(await fenceNewSupplyAgreement(db, supplier._id, buyer._id)))
          return errorResponse(403, "One of these companies has blocked trade with the other.");

        // Claim the units first. The filter pins the volume this request read, so a
        // concurrent take or a republish makes this a miss rather than a double fill.
        const claimFilter = {
          _id: listing._id,
          volumeCap: listing.volumeCap,
          expiresAtTurn: { $gt: turn },
        };
        const claimed = consumesListing
          ? (await listings.deleteOne(claimFilter)).deletedCount === 1
          : (await listings.updateOne(claimFilter, { $set: { volumeCap: remaining } }))
              .modifiedCount === 1;
        if (!claimed) {
          return errorResponse(
            409,
            "This offer changed while you were taking it. Refresh the board."
          );
        }

        const now = new Date();
        const currentTurn = capacity.currentTurn;
        const offer = makeOffer({
          revision: 1,
          proposedByCorpId: publisher._id,
          terms: {
            volumeCap: volume,
            pricePremium: premium,
            priceMode: "indexed",
            exclusive: false,
            ...(listing.durationTurns != null ? { durationTurns: listing.durationTurns } : {}),
          },
          proposedAt: now,
          proposedAtTurn: currentTurn,
        });
        const agreement: SupplyAgreement = {
          _id: new ObjectId(),
          ...(capacity.volumeCapValidated ? { volumeCapBasis: "scaledCapacity" as const } : {}),
          supplierCorpId: supplier._id,
          buyerCorpId: buyer._id,
          commodity: listing.commodity,
          ...(listing.stateId ? { stateId: listing.stateId } : {}),
          volumeCap: volume,
          pricePremium: premium,
          priceMode: "indexed",
          exclusive: false,
          ...(listing.durationTurns != null ? { durationTurns: listing.durationTurns } : {}),
          listingId: listing._id,
          status: "active",
          startsAtTurn: currentTurn,
          ...(listing.durationTurns != null
            ? { expiresAtTurn: currentTurn + listing.durationTurns }
            : {}),
          proposedByCorpId: publisher._id,
          currentOffer: offer,
          offers: [offer],
          createdAt: now,
          updatedAt: now,
        };
        await supplyAgreementsCollection(db).insertOne(agreement);

        await afterCommit(db, async () => {
          recordAudit({
            source: "api",
            action: "commodity.trade",
            category: "market",
            subject: { type: "supplyAgreement", id: agreement._id!, name: agreement.commodity },
            counterparty: { type: "corporation", id: publisher._id },
            refs: { corporationId: taker._id },
            delta: [
              { field: "status", before: null, after: "active" },
              { field: "listingId", before: null, after: listing._id },
              { field: "volumeCap", before: null, after: volume },
              { field: "pricePremium", before: null, after: premium },
              { field: "priceMode", before: null, after: "indexed" },
            ],
            outcome: "ok",
          });

          const terms = `${Math.round(volume * 100) / 100} units per turn at market price ${premium >= 0 ? "plus" : "minus"} ${Math.abs(Math.round(premium * 1000) / 10)}%.`;
          await notifySupplyAgreementEvent({
            recipient: publisher,
            actor: taker,
            agreementId: agreement._id!,
            commodity: listing.commodity,
            event: "taken",
            detail: terms,
          }).catch((error) =>
            logger.error("value-safety", "Supply agreement notification failed", error)
          );
          await notifySupplyAgreementEvent({
            recipient: taker,
            actor: publisher,
            agreementId: agreement._id!,
            commodity: listing.commodity,
            event: "started",
            detail: terms,
          }).catch((error) =>
            logger.error("value-safety", "Supply agreement notification failed", error)
          );
        });

        return NextResponse.json({
          success: true,
          agreementId: agreement._id!.toString(),
          status: "active",
          remainingVolume: consumesListing ? 0 : remaining,
        });
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
