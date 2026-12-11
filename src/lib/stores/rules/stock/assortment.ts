/**
 * Specialist vs generalist retail trade-off.
 *
 * Carrying every good brings one-stop-shopping traffic and loss-leader
 * leverage, at the cost of multi-category complexity and fierce price
 * competition (volume play: Walmart, Amazon). Focusing on a single good gives
 * a smaller customer pool, but earns higher category quality, lower spoilage,
 * and shoppers willing to pay a higher markup (margin play: Whole Foods,
 * Best Buy).
 */
import { STORE_GOODS } from "./types";

export interface AssortmentProfile {
  /** Number of distinct store goods carried. */
  carriedCount: number;
  /** Breadth in [0, 1]: 0 is a single-good specialist, 1 carries every store good. */
  breadth: number;
  /** Label for UI badges. */
  focusStyle: "specialist" | "focused" | "generalist";
  /** Category service multiplier: specialists earn higher quality/selection appeal. */
  serviceMultiplier: number;
  /** Multiplies choice price elasticity: specialists keep shoppers at higher markups. */
  elasticityMultiplier: number;
  /** Multiplies shelf spoilage: focusing on one supply chain cuts waste. */
  spoilageMultiplier: number;
  /** Extra running cost per unit sold for managing mixed categories under one roof. */
  complexityCostPerUnit: number;
}

/** Category service bonus for a single-good specialist (e.g. Whole Foods, Best Buy). */
export const SPECIALIST_SERVICE_BONUS = 0.28;
/** Price-sensitivity reduction for a single-good specialist (supports higher markups). */
export const SPECIALIST_ELASTICITY_DISCOUNT = 0.28;
/** Shelf-spoilage reduction for a single-good specialist. */
export const SPECIALIST_SPOILAGE_DISCOUNT = 0.2;
/** Extra per-unit running cost for carrying every category at once. */
export const GENERALIST_COMPLEXITY_COST = 0.025;

export function assortmentProfile(
  carriedCount: number,
  totalGoods: number = STORE_GOODS.length
): AssortmentProfile {
  const total = Math.max(1, Math.floor(totalGoods));
  const count = Math.min(total, Math.max(1, Math.floor(carriedCount)));
  const breadth = total <= 1 ? 0 : (count - 1) / (total - 1);
  const focus = 1 - breadth;
  const focusStyle = breadth === 0 ? "specialist" : breadth >= 1 ? "generalist" : "focused";

  return {
    carriedCount: count,
    breadth,
    focusStyle,
    serviceMultiplier: 1 + SPECIALIST_SERVICE_BONUS * focus,
    elasticityMultiplier: 1 - SPECIALIST_ELASTICITY_DISCOUNT * focus,
    spoilageMultiplier: 1 - SPECIALIST_SPOILAGE_DISCOUNT * focus,
    complexityCostPerUnit: GENERALIST_COMPLEXITY_COST * breadth,
  };
}
