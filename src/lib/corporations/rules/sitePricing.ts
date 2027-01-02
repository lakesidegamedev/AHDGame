/**
 * The price controls one site carries, and the write that stores them. Every
 * place that sets a price (the site page, the CEO's controls, an NPP) goes
 * through here, so a control left at its usual setting is always stored the
 * same way: not at all.
 */
import type { CorporateSector } from "@/lib/db/types/corporationSector";

export type SitePricingFields = Pick<
  CorporateSector,
  "pricingPosture" | "priceFloorMarkup" | "priceHoldTurns" | "inputBuying" | "goodPricing"
>;

export const SITE_PRICING_FIELDS = [
  "pricingPosture",
  "priceFloorMarkup",
  "priceHoldTurns",
  "inputBuying",
  "goodPricing",
] as const satisfies readonly (keyof SitePricingFields)[];

/** A key present with no value clears the control; an absent key leaves it alone. */
export function sitePricingUpdate(
  fields: Partial<SitePricingFields>,
  now: Date
): { $set: Record<string, unknown>; $unset?: Record<string, ""> } {
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, ""> = {};
  for (const key of SITE_PRICING_FIELDS) {
    if (!(key in fields)) continue;
    if (fields[key] === undefined) $unset[key] = "";
    else $set[key] = fields[key];
  }
  return Object.keys($unset).length > 0 ? { $set, $unset } : { $set };
}
