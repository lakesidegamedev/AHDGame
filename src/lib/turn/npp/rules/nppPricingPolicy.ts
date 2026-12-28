/**
 * Smooth active pricing posture and cost-plus defense for NPP sectors.
 *
 * Steps are deliberately small and bounded so autonomous price adjustments
 * defend margins in shortages and clear inventory in gluts without inducing
 * limit-cycle oscillation in the funded producer market.
 */

import type { CommodityType } from "@/lib/constants/commodities";
import { fundedReceiptUnitCostByCommodity } from "@/lib/market/costPlusPricing/rules";

export const NPP_PRICING_POSTURE_MIN = -0.15;
export const NPP_PRICING_POSTURE_MAX = 0.15;
export const NPP_PRICING_BASE_STEP = 0.02;

/** Below this ratio of cost-plus ask to live market price, cost-plus cuts revenue instead of defending margin. */
const COST_PLUS_BELOW_MARKET_THRESHOLD = 0.95;

export interface NppSectorPricingInput {
  sectorType: string;
  mothballed: boolean;
  currentPosture: number | null | undefined;
  /** Latest clearing effective posture (used as baseline when pricingPosture is unset). */
  effectivePosture?: number | null;
  currentMode: "market" | "costPlus" | undefined;
  /** Fraction of offered output sold in the latest settlement (0..1), or null when unread. */
  soldShare: number | null;
  /** Peak/weighted output price ratio (>1.15 indicates shortage; <0.88 indicates glut). */
  outputShortageScore: number;
  /** Input cost pressure ratio (>1.15 indicates expensive inputs squeezing margin). */
  inputPressure: number;
  /** Sector operating profit margin (%). */
  marginPct: number;
  /** CEO competence step scale in [0.5, 1.0]. */
  pricingStepScale: number;
  /**
   * Revenue-weighted ratio of this sector's cost-plus quote to live market
   * prices across its settled outputs, or null/undefined when unknown.
   */
  costPlusToMarketRatio?: number | null;
  /**
   * True when the subsidiary operates under the Group Supply objective and
   * this sector supplies a commodity the group consumes. Keeps pricing
   * competitive (no scarcity markups above benchmark) while preserving
   * cost-plus defense if margins turn negative.
   */
  groupSupplyTarget?: boolean;
}

export interface NppSectorPricingDecision {
  nextPosture: number | undefined;
  nextMode: "market" | "costPlus" | undefined;
  changed: boolean;
}

/**
 * Revenue-weighted ratio of a sector's cost-plus ask (unit cost * (1 + markup))
 * to live market unit prices across its settled outputs, or null when unknown.
 */
export function sectorCostPlusToMarketRatio(input: {
  settlement: Parameters<typeof fundedReceiptUnitCostByCommodity>[0];
  markup: number;
  marketUnitPriceOf: (commodity: CommodityType) => number | null;
}): number | null {
  const products = input.settlement?.products;
  if (!products?.length) return null;
  const lanePrices: Record<string, number | undefined> = {};
  for (const product of products) {
    const marketPrice = input.marketUnitPriceOf(product.commodity as CommodityType);
    if (marketPrice != null && marketPrice > 0) {
      lanePrices[`${product.commodity}|${product.book}`] = marketPrice;
    }
  }
  const unitCosts = fundedReceiptUnitCostByCommodity(input.settlement, lanePrices);
  const markupFactor = Math.max(0.01, 1 + (Number.isFinite(input.markup) ? input.markup : 0));
  let weightedRatio = 0;
  let weightSum = 0;
  for (const product of products) {
    const marketPrice = input.marketUnitPriceOf(product.commodity as CommodityType);
    if (marketPrice == null || !(marketPrice > 0)) continue;
    const settledCostPlus = (product as { costPlus?: { unitCost?: number } }).costPlus?.unitCost;
    const unitCost =
      typeof settledCostPlus === "number" && Number.isFinite(settledCostPlus) && settledCostPlus > 0
        ? settledCostPlus
        : unitCosts.get(product.commodity);
    if (unitCost == null || !(unitCost > 0)) continue;
    const units =
      typeof product.producedUnits === "number" && product.producedUnits > 0
        ? product.producedUnits
        : 1;
    const weight = units * marketPrice;
    weightedRatio += ((unitCost * markupFactor) / marketPrice) * weight;
    weightSum += weight;
  }
  return weightSum > 0 ? weightedRatio / weightSum : null;
}

function roundPosture(value: number): number {
  const clamped = Math.min(NPP_PRICING_POSTURE_MAX, Math.max(NPP_PRICING_POSTURE_MIN, value));
  return Math.round(clamped * 100) / 100;
}

export function decideNppSectorPricing(input: NppSectorPricingInput): NppSectorPricingDecision {
  // Start from the sector's explicit posture when set, otherwise inherit the
  // clearing engine's latest effective posture so switching to active pricing
  // never slashes an earned autoPosture shortage premium down to zero.
  const hasExplicitPosture =
    typeof input.currentPosture === "number" && Number.isFinite(input.currentPosture);
  const currentPosture = hasExplicitPosture
    ? roundPosture(input.currentPosture!)
    : typeof input.effectivePosture === "number" && Number.isFinite(input.effectivePosture)
      ? roundPosture(input.effectivePosture)
      : 0;
  const currentMode: "market" | "costPlus" =
    input.currentMode === "costPlus" ? "costPlus" : "market";

  if (input.mothballed || input.sectorType === "retail" || input.soldShare == null) {
    return { nextPosture: undefined, nextMode: undefined, changed: false };
  }

  const scale = Number.isFinite(input.pricingStepScale)
    ? Math.min(1, Math.max(0.5, input.pricingStepScale))
    : 0.5;
  const step = Math.max(0.01, Math.round(NPP_PRICING_BASE_STEP * scale * 100) / 100);
  const costPlusBelowMarket =
    typeof input.costPlusToMarketRatio === "number" &&
    Number.isFinite(input.costPlusToMarketRatio) &&
    input.costPlusToMarketRatio < COST_PLUS_BELOW_MARKET_THRESHOLD;

  let nextPosture = currentPosture;
  let nextMode: "market" | "costPlus" = currentMode;

  if (input.soldShare < 0.4) {
    // Severe glut: exit cost-plus and step down twice as fast to clear inventory before mothballing.
    const fastStep = Math.min(0.04, Math.round(step * 2 * 100) / 100);
    nextMode = "market";
    nextPosture = roundPosture(currentPosture - fastStep);
  } else if (input.soldShare < 0.7) {
    // Unsold output: leave cost-plus if stuck above clearing and step posture down smoothly.
    nextMode = "market";
    nextPosture = roundPosture(currentPosture - step);
  } else if (costPlusBelowMarket) {
    // Cost-plus quotes below the live market price, so market pricing recovers more revenue.
    nextMode = "market";
    if (input.groupSupplyTarget === true) {
      if (currentPosture > 0 && input.marginPct >= 3) {
        nextPosture = roundPosture(Math.max(0, currentPosture - step));
      } else if (currentPosture < 0 && (input.marginPct < 0 || input.soldShare >= 0.85)) {
        nextPosture = roundPosture(Math.min(0, currentPosture + step));
      }
    } else if (input.soldShare >= 0.98 && input.outputShortageScore >= 1.5) {
      const shortageStep = Math.max(step, Math.round(step * 1.5 * 100) / 100);
      nextPosture = roundPosture(currentPosture + shortageStep);
    } else if (
      (input.soldShare >= 0.95 && input.outputShortageScore >= 1.15) ||
      (input.marginPct < 0 && input.soldShare >= 0.85)
    ) {
      nextPosture = roundPosture(currentPosture + step);
    } else if (input.soldShare < 0.82 && currentPosture > 0.01) {
      nextPosture = roundPosture(currentPosture - 0.01);
    } else if (input.soldShare >= 0.85 && currentPosture < -0.01) {
      nextPosture = roundPosture(currentPosture + 0.01);
    }
  } else if (
    (input.marginPct < 3 && input.inputPressure >= 1.15 && input.soldShare >= 0.8) ||
    (input.marginPct < 0 && input.soldShare >= 0.85)
  ) {
    // Demand holds while costs squeeze or invert margin: defend unit cost recovery with cost-plus.
    nextMode = "costPlus";
    if (currentPosture < 0 || (currentMode === "costPlus" && input.marginPct < 0)) {
      nextPosture = roundPosture(currentPosture + step);
    }
  } else if (input.groupSupplyTarget === true) {
    // Group Supply Focus: keep captive/group benchmark pricing competitive instead
    // of hiking scarcity premiums above market, stepping existing markups down
    // toward 0 whenever margins are healthy.
    if (currentMode === "costPlus" && input.inputPressure < 1.05 && input.marginPct >= 3) {
      nextMode = "market";
    }
    if (currentPosture > 0 && input.marginPct >= 3) {
      nextPosture = roundPosture(Math.max(0, currentPosture - step));
    } else if (currentPosture < -0.01 && input.soldShare >= 0.85 && input.marginPct >= 5) {
      nextPosture = roundPosture(currentPosture + 0.01);
    }
  } else if (input.soldShare >= 0.98 && input.outputShortageScore >= 1.5 && input.marginPct >= 0) {
    // Sold out into a severe shortage: capture scarcity margin faster to self-fund expansion.
    const shortageStep = Math.max(step, Math.round(step * 1.5 * 100) / 100);
    nextMode = "market";
    nextPosture = roundPosture(currentPosture + shortageStep);
  } else if (input.soldShare >= 0.95 && input.outputShortageScore >= 1.15 && input.marginPct >= 0) {
    // Sold out into a genuine shortage: capture margin smoothly up to posture cap.
    nextMode = "market";
    nextPosture = roundPosture(currentPosture + step);
  } else if (input.soldShare < 0.82 && currentPosture > 0.01) {
    // Fill rate softening while priced above market: trim premium gently before glut builds.
    nextPosture = roundPosture(currentPosture - 0.01);
  } else if (input.soldShare >= 0.85 && input.marginPct >= 5) {
    // Healthy clearing: keep earned positive premiums, but recover from prior discounts
    // and step back from cost-plus once input pressure subsides.
    if (currentMode === "costPlus" && input.inputPressure < 1.05) {
      nextMode = "market";
    }
    if (currentPosture < -0.01) nextPosture = roundPosture(currentPosture + 0.01);
  }

  const postureChanged = nextPosture !== currentPosture;
  const modeChanged = nextMode !== currentMode;
  return {
    nextPosture: postureChanged ? nextPosture : undefined,
    nextMode: modeChanged ? nextMode : undefined,
    changed: postureChanged || modeChanged,
  };
}
