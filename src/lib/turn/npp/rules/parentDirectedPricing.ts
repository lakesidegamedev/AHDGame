import type { CorporateSector } from "@/lib/db/types";
import { PARENT_DIRECTED_PRICING_PROTECTION_TURNS } from "@/lib/constants/sectorStrategyTypes";

export { PARENT_DIRECTED_PRICING_PROTECTION_TURNS };

/**
 * True while a pricing directive set by the controlling parent's CEO for this
 * sector is shielded from the subsidiary's AI manager until `untilTurn`.
 */
export function isParentDirectedPricingProtected(
  sector: Pick<CorporateSector, "parentDirectedPricing">,
  turn: number
): boolean {
  const untilTurn = sector.parentDirectedPricing?.untilTurn;
  return typeof untilTurn === "number" && turn < untilTurn;
}
