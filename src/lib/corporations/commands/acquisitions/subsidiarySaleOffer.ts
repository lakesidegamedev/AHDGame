/**
 * Shell for parent-initiated subsidiary sale offers to player-run corporations.
 *
 * Loads cap-table facts for the portable eligibility rules (`rules/subsidiarySale.ts`),
 * enforces the existing net-asset valuation floor and transfer barriers, and creates
 * a pending `AcquisitionOffer` awaiting the buyer CEO's acceptance (subsidiary or merge).
 */

import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { AcquisitionOffer } from "@/lib/db/types/acquisitionOffer";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import { isEligibleAsSubsidiary } from "@/lib/corporations/subsidiaries/helpers";
import { resolveFormalizedGroups } from "@/lib/corporations/groups/groupMembership";
import { acquisitionsBarredByDivestiture } from "@/lib/corporations/mergerReview/gate";
import { createNotification } from "@/lib/notifications";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { mergerReviewsCollection } from "@/lib/db/repositories/mergerReviews";
import { controllerTransferBarrierError } from "./controllerTransferBarrier";
import { referenceValuation } from "./referenceValuation";
import { resolveAcquisitionOfferStatus } from "./resolveAcquisitionOfferStatus";
import {
  isEligiblePlayerBuyerCorp,
  subsidiarySaleBlock,
  wouldControlEdgeCreateCycle,
  type SubsidiarySaleBlock,
} from "./rules/subsidiarySale";
import { ACQUISITION_OFFER_DURATION_TURNS, playerTargetDealFailure } from "./rules";

export type SubsidiarySaleEligibilityResult = { ok: true } | ({ ok: false } & SubsidiarySaleBlock);

function hasActiveGroupTransition(parent: Corporation, corpIdHex: string): boolean {
  return (parent.pendingGroupTransitions ?? []).some(
    (t) => t.fromCorpId === corpIdHex || t.toCorpId === corpIdHex
  );
}

/**
 * Verify that `seller` may currently sell `target` (its formalized subsidiary)
 * to `buyer` (an independent, active player-run corporation). Runs at both
 * proposal and acceptance/execution time.
 */
export async function checkSubsidiarySaleEligibility(
  db: Db,
  input: { seller: Corporation; target: Corporation; buyer: Corporation }
): Promise<SubsidiarySaleEligibilityResult> {
  const { seller, target, buyer } = input;
  const groups = await resolveFormalizedGroups(db, {
    includeReserved: true,
    includeControl: true,
  });

  const sellerHex = seller._id.toString();
  const targetHex = target._id.toString();
  const buyerHex = buyer._id.toString();

  let targetControlsOthers = false;
  for (const [corpId, ctrl] of groups.parentControlByCorpId) {
    if (corpId !== targetHex && ctrl.corporationId === targetHex) {
      targetControlsOthers = true;
      break;
    }
  }

  const targetControllerId = groups.parentControlByCorpId.get(targetHex)?.corporationId;
  const buyerDirectParentId = groups.parentControlByCorpId.get(buyerHex)?.corporationId;
  const buyerInSellersGroup =
    groups.rootByCorpId.get(buyerHex) === sellerHex || buyerDirectParentId === sellerHex;

  const block = subsidiarySaleBlock({
    sellerStateOwned: seller.countryOwnerId != null || seller.ownershipState === "stateOwned",
    sellerIsFormalizedSubsidiary: seller.subsidiaryFormalizedAtTurn != null,
    sellerSuspended: seller.suspended === true,
    sellerCeoVacant: seller.ceoVacant === true,
    targetEqualsSeller: target._id.equals(seller._id),
    buyerEqualsSeller: buyer._id.equals(seller._id),
    buyerEqualsTarget: buyer._id.equals(target._id),
    targetStateOwned: !isEligibleAsSubsidiary(target),
    targetIsFormalizedSubsidiary: target.subsidiaryFormalizedAtTurn != null,
    sellerControlsTarget: targetControllerId === sellerHex,
    targetHasActiveGroupTransition: hasActiveGroupTransition(seller, targetHex),
    targetControlsOtherCorporations: targetControlsOthers,
    buyerStateOwned: buyer.countryOwnerId != null || buyer.ownershipState === "stateOwned",
    buyerIsPlayerRun: isEligiblePlayerBuyerCorp(buyer),
    buyerIsFormalizedSubsidiary: buyer.subsidiaryFormalizedAtTurn != null,
    buyerInSellersGroup,
    wouldCreateOwnershipCycle: wouldControlEdgeCreateCycle(
      buyerHex,
      targetHex,
      groups.parentControlByCorpId
    ),
  });

  return block ? { ok: false, ...block } : { ok: true };
}

export type ProposeSubsidiarySaleResult =
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      offerId: ObjectId;
      targetValuationAnchor: number;
      targetName: string;
      buyerName: string;
    };

/**
 * Parent CEO proposes selling a formalized subsidiary to a player-run buyer
 * corporation. The buyer's CEO reviews the offer in their Deals tab and chooses
 * whether to keep it as a subsidiary or merge it on acceptance.
 */
export async function proposeSubsidiarySaleOffer(
  db: Db,
  input: {
    seller: Corporation;
    targetId: ObjectId;
    buyerId: ObjectId;
    priceAnchor: number;
    proposerCharacterId: ObjectId;
    proposerUserId?: ObjectId;
    currentTurn: number;
  }
): Promise<ProposeSubsidiarySaleResult> {
  const {
    seller,
    targetId,
    buyerId,
    priceAnchor,
    proposerCharacterId,
    proposerUserId,
    currentTurn,
  } = input;

  if (!Number.isFinite(priceAnchor) || priceAnchor <= 0) {
    return { ok: false, error: "Sale price must be a positive amount.", status: 400 };
  }

  const corps = corporationsCollection(db);
  const [freshSeller, freshTarget, freshBuyer] = await Promise.all([
    corps.findOne({ _id: seller._id }),
    corps.findOne({ _id: targetId }),
    corps.findOne({ _id: buyerId }),
  ]);
  if (!freshSeller)
    return { ok: false, error: "Seller corporation no longer exists.", status: 404 };
  if (!freshTarget) return { ok: false, error: "Subsidiary corporation not found.", status: 404 };
  if (!freshBuyer) return { ok: false, error: "Buyer corporation not found.", status: 404 };

  const eligibility = await checkSubsidiarySaleEligibility(db, {
    seller: freshSeller,
    target: freshTarget,
    buyer: freshBuyer,
  });
  if (!eligibility.ok) {
    return { ok: false, error: eligibility.error, status: eligibility.status };
  }

  const barred = acquisitionsBarredByDivestiture(freshBuyer, currentTurn);
  if (barred) return { ok: false, error: barred, status: 403 };

  const offers = acquisitionOffersCollection<AcquisitionOffer>(db);
  const existing = await offers.findOne({
    acquirerCorporationId: freshBuyer._id,
    targetCorporationId: freshTarget._id,
    status: "pending",
  });
  if (existing) {
    if (typeof existing.expiresAtTurn === "number" && currentTurn > existing.expiresAtTurn) {
      await resolveAcquisitionOfferStatus(db, existing, "expired", currentTurn);
    } else {
      const blockedReview = await mergerReviewsCollection<MergerReview>(db).findOne(
        {
          acquirerCorporationId: freshBuyer._id,
          targetCorporationId: freshTarget._id,
          status: "blocked",
          crossOwnership: { $exists: false },
        },
        { projection: { _id: 1 } }
      );
      if (blockedReview) {
        await resolveAcquisitionOfferStatus(db, existing, "rejected", currentTurn);
      } else {
        return {
          ok: false,
          error: "A pending deal already exists for this subsidiary and buyer.",
          status: 409,
        };
      }
    }
  }

  for (const corporation of [freshSeller, freshTarget, freshBuyer]) {
    const restriction = await controllerTransferBarrierError(
      db,
      corporation,
      currentTurn,
      new Date()
    );
    if (restriction) return { ok: false, error: restriction, status: 403 };
  }

  const valuation = await referenceValuation(db, freshTarget);
  const valuationAnchor = Math.round(valuation.valuationAnchor);
  const roundedPrice = Math.round(priceAnchor);
  const failure = playerTargetDealFailure(freshTarget, valuation, roundedPrice, currentTurn);
  if (failure) return { ok: false, status: 400, error: failure.error };

  const now = new Date();
  const res = await offers.insertOne({
    acquirerCorporationId: freshBuyer._id,
    targetCorporationId: freshTarget._id,
    sellerCorporationId: freshSeller._id,
    initiatedBy: "seller",
    proposedByCharacterId: proposerCharacterId,
    ...(proposerUserId ? { proposedByUserId: proposerUserId } : {}),
    priceAnchor: roundedPrice,
    targetValuationAnchor: valuationAnchor,
    status: "pending",
    createdAtTurn: currentTurn,
    expiresAtTurn: currentTurn + ACQUISITION_OFFER_DURATION_TURNS,
    createdAt: now,
    updatedAt: now,
  } as AcquisitionOffer);

  if (freshBuyer.userId) {
    void createNotification({
      userId: freshBuyer.userId,
      type: "corp_vote_opened",
      title: "Subsidiary sale offer received",
      message: `${freshSeller.name} has offered to sell its subsidiary ${freshTarget.name} to ${freshBuyer.name} for ₳${roundedPrice.toLocaleString("en-US")}. Review it in the Deals tab to keep it as a subsidiary or merge it.`,
      metadata: {
        acquisitionOfferId: res.insertedId.toHexString(),
        corporationId: freshBuyer._id.toHexString(),
        targetCorporationId: freshTarget._id.toHexString(),
        sellerCorporationId: freshSeller._id.toHexString(),
      },
    });
  }

  if (
    freshTarget.userId &&
    (!freshSeller.userId || !freshTarget.userId.equals(freshSeller.userId)) &&
    (!freshBuyer.userId || !freshTarget.userId.equals(freshBuyer.userId))
  ) {
    void createNotification({
      userId: freshTarget.userId,
      type: "corp_vote_opened",
      title: "Subsidiary sale proposed",
      message: `${freshSeller.name} has offered to sell ${freshTarget.name} to ${freshBuyer.name} for ₳${roundedPrice.toLocaleString("en-US")}. If accepted, the buyer may keep ${freshTarget.name} as a subsidiary or merge it.`,
      metadata: {
        acquisitionOfferId: res.insertedId.toHexString(),
        corporationId: freshTarget._id.toHexString(),
        sellerCorporationId: freshSeller._id.toHexString(),
        acquirerCorporationId: freshBuyer._id.toHexString(),
      },
    });
  }

  return {
    ok: true,
    offerId: res.insertedId,
    targetValuationAnchor: valuationAnchor,
    targetName: freshTarget.name,
    buyerName: freshBuyer.name,
  };
}

export type SubsidiarySaleFloorQuoteResult =
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      targetId: string;
      targetName: string;
      valuationAnchor: number;
      minimumPriceAnchor: number;
    };

/**
 * Compute the net-asset sale price floor for a formalized subsidiary controlled
 * by `sellerId`, used by the parent CEO's sale modal before submitting an offer.
 */
export async function quoteSubsidiarySaleFloor(
  db: Db,
  input: { sellerId: ObjectId; targetId: ObjectId }
): Promise<SubsidiarySaleFloorQuoteResult> {
  const target = await corporationsCollection(db).findOne({ _id: input.targetId });
  if (!target) {
    return { ok: false, status: 404, error: "Subsidiary corporation not found" };
  }
  const controller = await resolveControllingCorporateParent(db, target);
  if (
    target.subsidiaryFormalizedAtTurn == null ||
    !controller ||
    !controller.corporationId.equals(input.sellerId)
  ) {
    return {
      ok: false,
      status: 403,
      error: "Only the controlling parent can quote a subsidiary sale.",
    };
  }
  const valuation = await referenceValuation(db, target);
  return {
    ok: true,
    targetId: target._id.toString(),
    targetName: target.name,
    valuationAnchor: Math.round(valuation.valuationAnchor),
    minimumPriceAnchor: Math.round(valuation.minimumPriceAnchor),
  };
}
