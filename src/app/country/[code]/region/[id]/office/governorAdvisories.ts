import type { CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";

export interface GovernorAdvisoryInput {
  viewerCanManage: boolean;
  awaitingAssentCount: number;
  gubernatorialActions: number;
  actionCap: number;
  onOpenLegislation: () => void;
  onOpenOrders: () => void;
}

/**
 * Pure derivation of factual, non-blocking live signals for regional executives
 * (Governors / First Ministers / Premiers). Returns `[]` for public viewers or
 * when no actionable thresholds trigger.
 */
export function buildGovernorAdvisories(input: GovernorAdvisoryInput): CountryAdvisoryItem[] {
  if (!input.viewerCanManage) return [];

  const items: CountryAdvisoryItem[] = [];

  if (input.awaitingAssentCount > 0) {
    const n = input.awaitingAssentCount;
    items.push({
      id: "governor-assent",
      tag: "Assent",
      tone: "warning",
      summary: `${n} ${n === 1 ? "bill awaits" : "bills await"} your signature or veto.`,
      detail: "Optional: sign, veto, or hold depending on strategy.",
      actionLabel: "Legislation →",
      onAction: input.onOpenLegislation,
    });
  }

  if (input.actionCap > 0 && input.gubernatorialActions >= input.actionCap) {
    items.push({
      id: "governor-ap-cap",
      tag: "AP cap",
      tone: "info",
      summary: `Office actions are at the cap (${input.gubernatorialActions}/${input.actionCap}).`,
      detail: "Further turn refills are paused until an action is spent.",
      actionLabel: "Orders →",
      onAction: input.onOpenOrders,
    });
  }

  return items;
}
