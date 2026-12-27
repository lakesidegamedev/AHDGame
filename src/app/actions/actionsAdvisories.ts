import type { CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";

export interface ActionsAdvisoryInput {
  actions: number;
  hoardingThreshold: number;
  infamy: number;
  campaignFunds: number;
  lowestPaidActionCost: number | null;
}

/**
 * Pure derivation of factual, non-blocking live signals shown on the Operations
 * (`/actions`) page. Emits items only when genuine resource thresholds trigger;
 * returns `[]` when healthy. Deliberately saving AP or taking aggressive plays
 * stays completely unblocked.
 */
export function buildActionsAdvisories({
  actions,
  hoardingThreshold,
  infamy,
  campaignFunds,
  lowestPaidActionCost,
}: ActionsAdvisoryInput): CountryAdvisoryItem[] {
  const items: CountryAdvisoryItem[] = [];

  if (actions > hoardingThreshold) {
    items.push({
      id: "actions-hoarding",
      tag: "AP cap",
      tone: "warning",
      summary: `You hold ${actions} AP (above the ${hoardingThreshold} AP hoarding threshold).`,
      detail: "Turn AP gain is dampened while hoarding — spend AP unless deliberately saving.",
    });
  }

  if (infamy >= 25) {
    items.push({
      id: "actions-infamy",
      tag: "Infamy",
      tone: "warning",
      summary: `Infamy is ${infamy.toFixed(1)} — attack and scandal penalties are elevated.`,
      detail: "Optional: favor steady influence or fundraising if you want infamy to cool down.",
    });
  }

  if (
    lowestPaidActionCost != null &&
    lowestPaidActionCost > 0 &&
    campaignFunds < lowestPaidActionCost &&
    actions >= 1
  ) {
    items.push({
      id: "actions-low-funds",
      tag: "Funds",
      tone: "info",
      summary: "Campaign funds are below the cost of paid operations.",
      detail: "Optional: run Fundraise or convert personal cash if you need campaign liquidity.",
    });
  }

  return items;
}
