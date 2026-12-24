/**
 * Pure valuation and eligibility rules for standalone parent -> subsidiary
 * minority squeeze-out / full buyout (S#506).
 *
 * A parent holding >50% voting power (and <100% equity) may buy out all
 * remaining minority shareholders and public float at the greater of:
 *  - market price + statutory buyout premium (10%, matching take-private),
 *  - realizable bank NAV floor per share (for chartered banks), or
 *  - asset reference valuation floor per share.
 */

import { PRIVATIZATION_BUYOUT_PREMIUM } from "@/lib/constants/corporations";

export const SUBSIDIARY_MINORITY_BUYOUT_PREMIUM_RATE = PRIVATIZATION_BUYOUT_PREMIUM;

export type MinorityBuyoutPriceBasis = "market" | "bankNav" | "assetValue";

export interface SubsidiaryMinorityBuyoutQuoteInput {
  totalShares: number;
  parentShares: number;
  parentVotingPct: number;
  publicFloat: number;
  sharePriceAnchor: number;
  assetFloorTotalAnchor: number;
  bankNavFloorPerShareAnchor: number;
  parentLiquidCapitalAnchor: number;
}

export interface SubsidiaryMinorityBuyoutQuote {
  eligible: boolean;
  reason: string | null;
  totalShares: number;
  parentShares: number;
  minorityShares: number;
  publicFloat: number;
  parentOwnershipPct: number;
  parentVotingPct: number;
  premiumRate: number;
  marketUnitAnchor: number;
  unitPriceAnchor: number;
  priceBasis: MinorityBuyoutPriceBasis;
  bankNavFloorApplied: boolean;
  totalCostAnchor: number;
  affordable: boolean;
  shortfallAnchor: number;
}

export function computeSubsidiaryMinorityBuyoutQuote(
  input: SubsidiaryMinorityBuyoutQuoteInput
): SubsidiaryMinorityBuyoutQuote {
  const totalShares = Math.max(
    0,
    Math.round(Number.isFinite(input.totalShares) ? input.totalShares : 0)
  );
  const parentShares = Math.max(
    0,
    Math.min(totalShares, Math.round(Number.isFinite(input.parentShares) ? input.parentShares : 0))
  );
  const publicFloat = Math.max(
    0,
    Math.round(Number.isFinite(input.publicFloat) ? input.publicFloat : 0)
  );
  const minorityShares = Math.max(0, totalShares - parentShares);
  const parentOwnershipPct =
    totalShares > 0 ? Math.round((parentShares / totalShares) * 10000) / 100 : 0;
  const parentVotingPct = Number.isFinite(input.parentVotingPct)
    ? Math.round(input.parentVotingPct * 100) / 100
    : parentOwnershipPct;

  const baseSharePriceAnchor =
    Number.isFinite(input.sharePriceAnchor) && input.sharePriceAnchor > 0
      ? input.sharePriceAnchor
      : 0;
  const marketUnitAnchor =
    Math.round(baseSharePriceAnchor * (1 + SUBSIDIARY_MINORITY_BUYOUT_PREMIUM_RATE) * 10000) /
    10000;

  let unitPriceAnchor = marketUnitAnchor;
  let priceBasis: MinorityBuyoutPriceBasis = "market";
  let bankNavFloorApplied = false;

  if (
    Number.isFinite(input.bankNavFloorPerShareAnchor) &&
    input.bankNavFloorPerShareAnchor > unitPriceAnchor
  ) {
    unitPriceAnchor = Math.round(input.bankNavFloorPerShareAnchor * 10000) / 10000;
    priceBasis = "bankNav";
    bankNavFloorApplied = true;
  }

  const assetFloorPerShare =
    totalShares > 0 &&
    Number.isFinite(input.assetFloorTotalAnchor) &&
    input.assetFloorTotalAnchor > 0
      ? input.assetFloorTotalAnchor / totalShares
      : 0;
  if (assetFloorPerShare > unitPriceAnchor) {
    unitPriceAnchor = Math.round(assetFloorPerShare * 10000) / 10000;
    priceBasis = "assetValue";
  }

  let reason: string | null = null;
  if (totalShares <= 0) {
    reason = "Subsidiary has no issued shares.";
  } else if (parentVotingPct <= 50) {
    reason =
      "Parent corporation must hold more than 50% voting power to execute a minority buyout.";
  } else if (minorityShares <= 0) {
    reason = "This subsidiary is already 100% wholly owned by the parent corporation.";
  } else if (!(unitPriceAnchor > 0)) {
    reason = "Unable to determine a positive buyout valuation for this subsidiary.";
  }

  const totalCostAnchor = reason === null ? Math.ceil(minorityShares * unitPriceAnchor) : 0;
  const availableAnchor =
    Number.isFinite(input.parentLiquidCapitalAnchor) && input.parentLiquidCapitalAnchor > 0
      ? input.parentLiquidCapitalAnchor
      : 0;
  const shortfallAnchor = Math.max(0, totalCostAnchor - availableAnchor);

  return {
    eligible: reason === null,
    reason,
    totalShares,
    parentShares,
    minorityShares,
    publicFloat,
    parentOwnershipPct,
    parentVotingPct,
    premiumRate: SUBSIDIARY_MINORITY_BUYOUT_PREMIUM_RATE,
    marketUnitAnchor,
    unitPriceAnchor,
    priceBasis,
    bankNavFloorApplied,
    totalCostAnchor,
    affordable: reason === null && shortfallAnchor === 0,
    shortfallAnchor,
  };
}
