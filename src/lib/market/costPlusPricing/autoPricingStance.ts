/**
 * Set-and-forget automatic pricing stances for once-a-day players.
 *
 * Instead of micromanaging a raw posture slider every 2-hour turn, a CEO picks
 * one of three plain-English auto stances (`balanced`, `undercut`, `margin`).
 * The funded producer market's automatic seller engine (shortage ask steps,
 * bracket narrowing, and cost-floor protection) handles turn-by-turn repricing
 * automatically around that stance.
 */

export const AUTO_PRICING_STANCES = ["balanced", "undercut", "margin"] as const;
export type AutoPricingStance = (typeof AUTO_PRICING_STANCES)[number];

export interface AutoPricingStanceSpec {
  id: AutoPricingStance;
  label: string;
  shortLabel: string;
  description: string;
  /** Target markup over the market anchor used by the automatic seller controller. */
  targetMarkup: number;
}

export const AUTO_PRICING_STANCE_SPECS: Readonly<Record<AutoPricingStance, AutoPricingStanceSpec>> =
  {
    balanced: {
      id: "balanced",
      label: "Auto: Smart Market",
      shortLabel: "Smart Market",
      description:
        "Raises price automatically when you sell out and lowers it when stock piles up. Best set-and-forget mode.",
      targetMarkup: 0,
    },
    undercut: {
      id: "undercut",
      label: "Auto: Win Share (-8%)",
      shortLabel: "Win Share",
      description:
        "Automatically stays 8% cheaper than the market average to sell out first and steal share from rivals.",
      targetMarkup: -0.08,
    },
    margin: {
      id: "margin",
      label: "Auto: High Margin (+15%)",
      shortLabel: "High Margin",
      description:
        "Automatically holds +15% above market to maximize profit per unit sold, accepting slightly lower volume.",
      targetMarkup: 0.15,
    },
  };

export function isAutoPricingStance(value: unknown): value is AutoPricingStance {
  return value === "balanced" || value === "undercut" || value === "margin";
}

export function resolveAutoPricingTargetMarkup(stance: AutoPricingStance | null | undefined): number {
  if (!stance || !isAutoPricingStance(stance)) return 0;
  return AUTO_PRICING_STANCE_SPECS[stance].targetMarkup;
}
