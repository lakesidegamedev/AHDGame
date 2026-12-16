/**
 * Pure decision rules for NPP corporate capital actions:
 *  - working-capital bank loans (short-term liquidity bridge for profitable corps);
 *  - ordinary corporate bond issuance (bounded growth credit);
 *  - buying listed sectors on the secondary market (cheaper than greenfield);
 *  - share buybacks (cash-rich mature firms returning capital);
 *  - safe share issuance (STRICTLY blocked when any controlling corporate parent
 *    holds >50% or the company is a formalized subsidiary).
 */

import { isMarketSaturated } from "@/lib/turn/npp/rules/marketSaturation";

export const NPP_WORKING_CAPITAL_TERM_TURNS = 24;
export const NPP_WORKING_CAPITAL_MAX_PROFIT_TURNS = 6;
export const NPP_SHARE_BUYBACK_MAX_FRACTION = 0.02;
export const NPP_SHARE_BUYBACK_SURPLUS_SHARE = 0.15;
export const NPP_SHARE_BUYBACK_MIN_FLOAT_FRACTION = 0.2;
export const NPP_SHARE_ISSUE_MAX_FRACTION = 0.05;

export interface WorkingCapitalLoanPlan {
  principalLocal: number;
  termTurns: number;
}

/**
 * Profitable private NPP corporation squeezed below its cash floor requests a
 * short-term working-capital loan sized to restore 1.4x cash floor without
 * exceeding 6 turns of trailing profit.
 */
export function selectNppWorkingCapitalLoan(input: {
  borrowAllowed: boolean;
  isStateOwned: boolean;
  passive: boolean;
  distressed: boolean;
  cashLocal: number;
  cashFloorLocal: number;
  trailingProfitPerTurnLocal: number;
  existingDebtServicePerTurnLocal: number;
}): WorkingCapitalLoanPlan | null {
  if (!input.borrowAllowed || input.isStateOwned || input.passive || input.distressed) return null;
  if (!(input.trailingProfitPerTurnLocal > 0) || !(input.cashFloorLocal > 0)) return null;
  if (input.cashLocal >= input.cashFloorLocal) return null;
  // Require healthy debt coverage before adding new working-capital debt.
  if (input.existingDebtServicePerTurnLocal >= input.trailingProfitPerTurnLocal * 0.35) return null;

  const targetCash = input.cashFloorLocal * 1.4;
  const need = Math.max(0, targetCash - input.cashLocal);
  const maxPrincipal = input.trailingProfitPerTurnLocal * NPP_WORKING_CAPITAL_MAX_PROFIT_TURNS;
  const principalLocal = Math.round(Math.min(need, maxPrincipal));
  if (!(principalLocal >= Math.max(100, input.cashFloorLocal * 0.15))) return null;
  return { principalLocal, termTurns: NPP_WORKING_CAPITAL_TERM_TURNS };
}

export interface OrdinaryBondIssuePlan {
  amountLocal: number;
  maturityTurns: 96 | 240 | 336;
}

/**
 * Healthy expanding NPP corporation with low leverage and cash under 2x floor
 * may issue an ordinary corporate bond bounded by available bond-pool liquidity
 * and conservative debt-to-equity headroom.
 */
export function selectNppOrdinaryBondIssue(input: {
  borrowAllowed: boolean;
  allowInvestment: boolean;
  isStateOwned: boolean;
  passive: boolean;
  distressed: boolean;
  strategy: string;
  marginPct: number;
  cashLocal: number;
  cashFloorLocal: number;
  totalEquityLocal: number;
  existingDebtLocal: number;
  availableBondCapacityLocal: number;
  poolCashLocal: number;
  cooldownClear: boolean;
}): OrdinaryBondIssuePlan | null {
  if (
    !input.borrowAllowed ||
    !input.allowInvestment ||
    input.isStateOwned ||
    input.passive ||
    input.distressed ||
    !input.cooldownClear
  ) {
    return null;
  }
  if (input.strategy !== "expand" || input.marginPct < 12) return null;
  if (!(input.totalEquityLocal > 0) || !(input.cashFloorLocal > 0)) return null;
  if (input.cashLocal >= input.cashFloorLocal * 2) return null;
  // Keep leverage conservative: existing debt below 25% of equity.
  if (input.existingDebtLocal >= input.totalEquityLocal * 0.25) return null;

  const targetRaise = Math.min(
    input.cashFloorLocal * 2.5,
    input.totalEquityLocal * 0.2 - input.existingDebtLocal,
    input.availableBondCapacityLocal,
    input.poolCashLocal * 0.1
  );
  const amountLocal = Math.floor(targetRaise / 1000) * 1000;
  if (!(amountLocal >= 10_000)) return null;
  return { amountLocal, maturityTurns: 96 };
}

export interface ListedSectorCandidate {
  sectorId: string;
  sellerCorpId: string;
  sellerRootId?: string;
  stateId: string;
  countryId: string;
  sectorType: string;
  priceAnchor: number;
  bookValueAnchor: number;
  capitalStock: number;
  profitMargin: number;
  foreclosed?: boolean;
}

/**
 * Pick the best listed sector for an NPP buyer when buying existing capacity is
 * meaningfully cheaper than greenfield replacement and fits logistics, cash,
 * country, and operator policy rails.
 */
export function selectNppListedSectorPurchase(input: {
  buyerCorpId: string;
  buyerRootId?: string;
  buyerCountryId: string;
  primaryType: string;
  secondaryType?: string | null;
  primaryIndustryOnly: boolean;
  allowedRegions: readonly string[] | null;
  allowedSectorTypes: ReadonlySet<string> | null;
  allowedCountryIds: ReadonlySet<string> | null;
  equityAllowed: boolean;
  foundAllowed: boolean;
  allowInvestment: boolean;
  isStateOwned: boolean;
  passive: boolean;
  cashAboveFloorAnchor: number;
  hasLogisticsSlot: boolean;
  maxReplacementRatio: number;
  existingBuckets: ReadonlySet<string>;
  listings: readonly ListedSectorCandidate[];
  /** Optional shortage score (>1 shortage, <1 glut) to prefer bargain plants in starved markets. */
  shortageScoreOf?: (item: { countryId: string; stateId: string; sectorType: string }) => number;
  /** Optional cell saturation reader; skips listings in already-saturated markets. */
  marketSaturationOf?: (item: { stateId: string; sectorType: string }) => number | null;
}): ListedSectorCandidate | null {
  if (
    !input.equityAllowed ||
    !input.foundAllowed ||
    !input.allowInvestment ||
    input.isStateOwned ||
    input.passive ||
    !input.hasLogisticsSlot ||
    !(input.cashAboveFloorAnchor > 0)
  ) {
    return null;
  }

  let best: { candidate: ListedSectorCandidate; score: number } | null = null;
  for (const item of input.listings) {
    if (item.foreclosed) continue;
    if (item.sellerCorpId === input.buyerCorpId) continue;
    // Skip intra-group related-party purchases in automated M&A.
    if (input.buyerRootId && item.sellerRootId && item.sellerRootId === input.buyerRootId) continue;
    if (!(item.priceAnchor > 0) || !(item.capitalStock > 0) || !(item.bookValueAnchor > 0))
      continue;
    if (item.priceAnchor > input.cashAboveFloorAnchor * 0.6) continue;
    // Country rail: stay domestic unless parent explicitly listed allowed foreign countries.
    const countryOk =
      input.allowedCountryIds !== null
        ? input.allowedCountryIds.has(item.countryId)
        : item.countryId === input.buyerCountryId;
    if (!countryOk) continue;
    if (input.allowedSectorTypes !== null && !input.allowedSectorTypes.has(item.sectorType))
      continue;
    if (input.primaryIndustryOnly && item.sectorType !== input.primaryType) continue;
    if (
      !input.primaryIndustryOnly &&
      item.sectorType !== input.primaryType &&
      item.sectorType !== input.secondaryType
    ) {
      continue;
    }
    if (input.allowedRegions && input.allowedRegions.length > 0) {
      if (!input.allowedRegions.includes(item.stateId)) continue;
    }
    if (input.existingBuckets.has(`${item.stateId}:${item.sectorType}`)) continue;
    if (
      input.marketSaturationOf &&
      isMarketSaturated(
        input.marketSaturationOf({ stateId: item.stateId, sectorType: item.sectorType })
      )
    ) {
      continue;
    }

    const priceToBook = item.priceAnchor / item.bookValueAnchor;
    if (priceToBook > input.maxReplacementRatio) continue;
    const shortage = input.shortageScoreOf
      ? input.shortageScoreOf({
          countryId: item.countryId,
          stateId: item.stateId,
          sectorType: item.sectorType,
        })
      : 1;
    // Skip deeply loss-making listings unless real shortage demand justifies a turnaround.
    if (item.profitMargin < -15 && shortage < 1.15) continue;
    const shortageWeight = Math.min(1.8, Math.max(0.6, shortage));
    // Value score: deeper discount to book + healthy margin + shortage demand beats value traps.
    const marginBonus = item.profitMargin > 0 ? 1 + Math.min(0.5, item.profitMargin / 100) : 0.7;
    const score = (1 / Math.max(0.1, priceToBook)) * marginBonus * shortageWeight;
    if (!best || score > best.score) best = { candidate: item, score };
  }
  return best?.candidate ?? null;
}

export interface ShareBuybackPlan {
  shares: number;
  costLocal: number;
}

/**
 * Cash-rich public NPP corporation buys back public float shares when holding
 * ample surplus cash and share price is reasonable relative to book value.
 */
export function selectNppShareBuyback(input: {
  equityAllowed: boolean;
  isStateOwned: boolean;
  isPrivate: boolean;
  passive: boolean;
  profitable: boolean;
  cashLocal: number;
  cashFloorLocal: number;
  totalShares: number;
  publicFloat: number;
  sharePriceLocal: number;
  bookValuePerShareLocal: number;
}): ShareBuybackPlan | null {
  if (
    !input.equityAllowed ||
    input.isStateOwned ||
    input.isPrivate ||
    input.passive ||
    !input.profitable
  ) {
    return null;
  }
  if (
    !(input.totalShares > 0) ||
    !(input.publicFloat > 0) ||
    !(input.sharePriceLocal > 0) ||
    !(input.cashFloorLocal > 0)
  ) {
    return null;
  }
  // Keep at least 3x cash floor before spending on buybacks.
  if (input.cashLocal < input.cashFloorLocal * 3) return null;
  // Only buy back when shares are not richly overvalued relative to book.
  if (
    input.bookValuePerShareLocal > 0 &&
    input.sharePriceLocal > input.bookValuePerShareLocal * 1.15
  ) {
    return null;
  }
  const minFloatShares = Math.ceil(input.totalShares * NPP_SHARE_BUYBACK_MIN_FLOAT_FRACTION);
  const floatHeadroom = Math.max(0, input.publicFloat - minFloatShares);
  if (floatHeadroom <= 0) return null;

  const surplusBudget = Math.max(0, input.cashLocal - input.cashFloorLocal * 2);
  const budget = surplusBudget * NPP_SHARE_BUYBACK_SURPLUS_SHARE;
  const maxSharesByFraction = Math.floor(input.totalShares * NPP_SHARE_BUYBACK_MAX_FRACTION);
  const affordableShares = Math.floor(budget / input.sharePriceLocal);
  const shares = Math.min(floatHeadroom, maxSharesByFraction, affordableShares);
  if (!(shares >= 1)) return null;
  const costLocal = Math.round(shares * input.sharePriceLocal * 100) / 100;
  if (!(costLocal > 0) || input.cashLocal - costLocal < input.cashFloorLocal * 2) return null;
  return { shares, costLocal };
}

export interface ShareIssuancePlan {
  newShares: number;
  percent: number;
}

/**
 * Expanding non-subsidiary public NPP corporation raises bounded growth equity.
 *
 * HARD CONTROL INVARIANT: Formalized subsidiaries and ANY corporation with a
 * controlling corporate parent (>50% voting power, including reserved shares)
 * NEVER issue shares autonomously so parent control is never diluted.
 */
export function selectNppShareIssuance(input: {
  equityAllowed: boolean;
  allowInvestment: boolean;
  isStateOwned: boolean;
  isPrivate: boolean;
  isFormalizedSubsidiary: boolean;
  maxCorporateHolderShareFraction: number;
  passive: boolean;
  distressed: boolean;
  hasOpenVoteOrPendingIssuance: boolean;
  cooldownClear: boolean;
  strategy: string;
  profitable: boolean;
  marginPct: number;
  cashLocal: number;
  cashFloorLocal: number;
  totalShares: number;
  sharePriceLocal: number;
  poolCashLocal: number;
}): ShareIssuancePlan | null {
  if (
    !input.equityAllowed ||
    !input.allowInvestment ||
    input.isStateOwned ||
    input.isPrivate ||
    input.isFormalizedSubsidiary ||
    input.passive ||
    input.distressed ||
    input.hasOpenVoteOrPendingIssuance ||
    !input.cooldownClear
  ) {
    return null;
  }
  // Never dilute a controlling corporate parent (or risk crossing <= 50%).
  if (input.maxCorporateHolderShareFraction > 0.5) return null;
  if (input.strategy !== "expand" || !input.profitable || input.marginPct < 10) return null;
  if (
    !(input.totalShares > 0) ||
    !(input.sharePriceLocal > 0) ||
    !(input.cashFloorLocal > 0) ||
    !(input.poolCashLocal > 0)
  ) {
    return null;
  }
  if (input.cashLocal >= input.cashFloorLocal * 1.5) return null;

  const desiredRaise = Math.min(input.cashFloorLocal * 2, input.poolCashLocal * 0.08);
  const sharesForRaise = Math.floor(desiredRaise / input.sharePriceLocal);
  const maxShares = Math.floor(input.totalShares * NPP_SHARE_ISSUE_MAX_FRACTION);
  const newShares = Math.min(sharesForRaise, maxShares);
  if (!(newShares >= 1)) return null;
  const percent = Math.round((newShares / input.totalShares) * 10000) / 100;
  if (!(percent > 0)) return null;
  return { newShares, percent };
}
