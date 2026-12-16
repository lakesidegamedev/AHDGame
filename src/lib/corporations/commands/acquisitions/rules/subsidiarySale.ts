/**
 * Portable rules for parent-initiated subsidiary sales to player corporations.
 *
 * Plain data in, plain data out: no database, clock, randomness or environment.
 */

import type {
  AcquisitionOfferInitiator,
  AcquisitionOutcome,
} from "@/lib/db/types/acquisitionOffer";

export interface SubsidiarySaleOfferLike {
  initiatedBy?: AcquisitionOfferInitiator;
  sellerCorporationId?: unknown;
}

/** True when the controlling parent opened the offer to sell a subsidiary. */
export function isSellerInitiatedOffer(offer: SubsidiarySaleOfferLike): boolean {
  return offer.initiatedBy === "seller" && offer.sellerCorporationId != null;
}

export interface PlayerBuyerLike {
  countryOwnerId?: unknown;
  ownershipState?: string | null;
  suspended?: boolean;
  ceoVacant?: boolean;
  ceoType?: "character" | "imperial" | "npp";
  caretakerCeo?: unknown;
  userId?: { toString(): string } | string | null;
}

const SYSTEM_USER_ID = "000000000000000000000000";

/**
 * True when a corporation has a human player controlling it who can review and
 * accept a subsidiary sale offer. Excludes state-owned, imperial, vacant,
 * suspended, and autonomous AI-run (NPP) corporations.
 */
export function isEligiblePlayerBuyerCorp(corp: PlayerBuyerLike): boolean {
  if (corp.countryOwnerId || corp.ownershipState === "stateOwned") return false;
  if (corp.suspended || corp.ceoVacant === true) return false;
  if (!corp.userId || corp.userId.toString() === SYSTEM_USER_ID) return false;
  if (corp.ceoType === "imperial") return false;
  if (corp.ceoType === "npp" && !corp.caretakerCeo) return false;
  return true;
}

export interface SubsidiarySaleFacts {
  sellerStateOwned: boolean;
  sellerIsFormalizedSubsidiary: boolean;
  sellerSuspended: boolean;
  sellerCeoVacant: boolean;
  targetEqualsSeller: boolean;
  buyerEqualsSeller: boolean;
  buyerEqualsTarget: boolean;
  targetStateOwned: boolean;
  targetIsFormalizedSubsidiary: boolean;
  /** Seller currently holds >50% voting power in target. */
  sellerControlsTarget: boolean;
  /** Target is currently part of an active group merge or sector transfer. */
  targetHasActiveGroupTransition: boolean;
  /** Target controls other corporations (chaining is disallowed). */
  targetControlsOtherCorporations: boolean;
  buyerStateOwned: boolean;
  buyerIsPlayerRun: boolean;
  buyerIsFormalizedSubsidiary: boolean;
  /** Buyer is controlled by the selling parent (same corporate group). */
  buyerInSellersGroup: boolean;
  wouldCreateOwnershipCycle: boolean;
}

export interface SubsidiarySaleBlock {
  error: string;
  status: number;
}

/**
 * First reason a parent-initiated subsidiary sale offer cannot proceed, or null
 * when allowed. Checked at both proposal and acceptance time.
 */
export function subsidiarySaleBlock(facts: SubsidiarySaleFacts): SubsidiarySaleBlock | null {
  if (
    facts.sellerStateOwned ||
    facts.sellerIsFormalizedSubsidiary ||
    facts.sellerSuspended ||
    facts.sellerCeoVacant
  ) {
    return {
      error: "This corporation cannot sell subsidiaries.",
      status: 403,
    };
  }
  if (facts.targetEqualsSeller || facts.buyerEqualsSeller || facts.buyerEqualsTarget) {
    return {
      error: "Choose a distinct subsidiary and buyer corporation.",
      status: 400,
    };
  }
  if (facts.targetStateOwned) {
    return {
      error: "State-owned corporations cannot be sold as subsidiaries.",
      status: 400,
    };
  }
  if (!facts.targetIsFormalizedSubsidiary) {
    return {
      error: "Only formalized subsidiaries can be sold to another corporation.",
      status: 400,
    };
  }
  if (!facts.sellerControlsTarget) {
    return {
      error: "Only the controlling parent corporation can sell this subsidiary.",
      status: 403,
    };
  }
  if (facts.targetHasActiveGroupTransition) {
    return {
      error:
        "This subsidiary is in an active group merger or sector transfer. Finish or cancel that transition first.",
      status: 409,
    };
  }
  if (facts.targetControlsOtherCorporations) {
    return {
      error:
        "This subsidiary controls other corporations and cannot be sold while it has subsidiaries of its own.",
      status: 400,
    };
  }
  if (facts.buyerStateOwned) {
    return {
      error: "State-owned corporations cannot buy subsidiaries.",
      status: 400,
    };
  }
  if (!facts.buyerIsPlayerRun) {
    return {
      error: "Subsidiaries can only be sold to active player-run corporations.",
      status: 400,
    };
  }
  if (facts.buyerInSellersGroup) {
    return {
      error:
        "Cannot sell a subsidiary to another corporation in your own group. Use Group Merge instead.",
      status: 400,
    };
  }
  if (facts.buyerIsFormalizedSubsidiary) {
    return {
      error:
        "A formalized subsidiary cannot buy another subsidiary. Choose an independent player corporation.",
      status: 400,
    };
  }
  if (facts.wouldCreateOwnershipCycle) {
    return {
      error: "Selling this subsidiary to that buyer would create a circular ownership loop.",
      status: 400,
    };
  }
  return null;
}

/**
 * Shared breakdown of gross sale price into parent proceeds and minority/float
 * buyout payouts, keeping UI previews reconciled with pro-rata settlement.
 */
export function estimateSubsidiarySaleProceeds(input: {
  priceAnchor: number;
  parentOwnershipPct: number;
}): {
  totalPriceAnchor: number;
  parentProceedsAnchor: number;
  minorityPayoutAnchor: number;
} {
  const total =
    Number.isFinite(input.priceAnchor) && input.priceAnchor > 0 ? Math.round(input.priceAnchor) : 0;
  const pct = Number.isFinite(input.parentOwnershipPct)
    ? Math.max(0, Math.min(100, input.parentOwnershipPct))
    : 0;
  const parentProceedsAnchor = Math.round((total * pct) / 100);
  const minorityPayoutAnchor = Math.max(0, total - parentProceedsAnchor);
  return {
    totalPriceAnchor: total,
    parentProceedsAnchor,
    minorityPayoutAnchor,
  };
}

/** Resolve the buyer's requested outcome when accepting a seller-initiated sale offer. */
export function resolveBuyerSaleOutcome(
  requested: AcquisitionOutcome | undefined
): AcquisitionOutcome {
  return requested === "merge" ? "merge" : "subsidiary";
}

/**
 * True when making `parentId` control `targetId` introduces a control cycle
 * (i.e. `parentId === targetId` or `targetId` already controls `parentId`
 * transitively along `parentByCorpId`).
 */
export function wouldControlEdgeCreateCycle(
  parentId: string,
  targetId: string,
  parentByCorpId: ReadonlyMap<string, { corporationId: string }>
): boolean {
  if (parentId === targetId) return true;
  const seen = new Set<string>([parentId]);
  let cursor = parentByCorpId.get(parentId)?.corporationId;
  while (cursor) {
    if (cursor === targetId) return true;
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = parentByCorpId.get(cursor)?.corporationId;
  }
  return false;
}
