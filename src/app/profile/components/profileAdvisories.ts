import type { CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";

export interface ProfileAdvisoryInput {
  actions: number;
  actionHoarding: boolean;
  infamy: number;
  favorability: number;
  hasParty: boolean;
  partiesHref: string;
}

/**
 * Pure derivation of factual, non-blocking live signals for the player's own
 * profile page. Emits items only when genuine thresholds are crossed; returns
 * `[]` in calm, healthy states. Never renders on public character views.
 */
export function buildProfileAdvisories({
  actions,
  actionHoarding,
  infamy,
  favorability,
}: ProfileAdvisoryInput): CountryAdvisoryItem[] {
  const items: CountryAdvisoryItem[] = [];

  if (actionHoarding) {
    items.push({
      id: "action-hoarding",
      tag: "AP cap",
      tone: "warning",
      summary: `Action points are in the hoarding range (${actions} AP) — turn regeneration is reduced.`,
      detail: "Optional: spend AP on operations unless saving for a major turn.",
      actionLabel: "Operations →",
      href: "/actions",
    });
  }

  if (infamy >= 25) {
    items.push({
      id: "elevated-infamy",
      tag: "Infamy",
      tone: "warning",
      summary: `Elevated infamy (${infamy.toFixed(1)}) is reducing influence and party gain.`,
      detail: "Optional: weigh lower-risk operations if not running an aggressive strategy.",
      actionLabel: "Operations →",
      href: "/actions",
    });
  }

  if (favorability < 40) {
    items.push({
      id: "low-favorability",
      tag: "Standing",
      tone: "warning",
      summary: `Public favorability is ${favorability.toFixed(1)}%.`,
      detail: "Optional: campaign or rebuild standing before your next race.",
      actionLabel: "Operations →",
      href: "/actions",
    });
  }

  return items;
}
