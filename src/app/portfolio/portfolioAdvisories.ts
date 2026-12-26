import type { CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";

export interface PortfolioAdvisoryInput {
  garnishedPerTurnInternal: number;
  drawFrozen: boolean;
  arrearsTotal: number;
  locOutstandingInternal: number;
  locLimitInternal: number;
  unpaidTaxAnchor: number;
  defaultedBondCount: number;
  formatAmount: (n: number) => string;
  onOpenSection: (section: "loans" | "bonds" | "taxes") => void;
}

/**
 * Pure derivation of factual, non-blocking live signals for a player's own
 * portfolio. Returns `[]` when everything is healthy. Never rendered on
 * read-only `/portfolio/[characterId]` views.
 */
export function buildPortfolioAdvisories(input: PortfolioAdvisoryInput): CountryAdvisoryItem[] {
  const items: CountryAdvisoryItem[] = [];

  if (input.garnishedPerTurnInternal > 0) {
    items.push({
      id: "loc-garnishment",
      tag: "Garnished",
      tone: "error",
      summary: `~${input.formatAmount(input.garnishedPerTurnInternal)}/turn of bond income is being garnished by your LOC lender.`,
      detail: "Optional: pay down LOC balance in Loans to clear garnishment.",
      actionLabel: "Loans →",
      onAction: () => input.onOpenSection("loans"),
    });
  }

  if (input.drawFrozen || input.arrearsTotal > 0) {
    items.push({
      id: "loc-arrears",
      tag: "LOC arrears",
      tone: "warning",
      summary:
        input.arrearsTotal > 0
          ? `Line of credit has ${input.formatAmount(input.arrearsTotal)} in arrears.`
          : "Line of credit draws are currently frozen.",
      detail: "Review repayment terms in Loans if you want to restore borrowing.",
      actionLabel: "Loans →",
      onAction: () => input.onOpenSection("loans"),
    });
  } else if (
    input.locLimitInternal > 0 &&
    input.locOutstandingInternal / input.locLimitInternal >= 0.8
  ) {
    const pct = Math.round((input.locOutstandingInternal / input.locLimitInternal) * 100);
    items.push({
      id: "loc-utilization",
      tag: "Credit line",
      tone: "warning",
      summary: `LOC utilization is ${pct}% of your limit.`,
      detail: "Optional: monitor utilization if relying on leverage.",
      actionLabel: "Loans →",
      onAction: () => input.onOpenSection("loans"),
    });
  }

  if (input.defaultedBondCount > 0) {
    const n = input.defaultedBondCount;
    items.push({
      id: "defaulted-bonds",
      tag: "Bonds",
      tone: "warning",
      summary: `${n} sovereign bond ${n === 1 ? "holding is" : "holdings are"} in default.`,
      actionLabel: "Bonds →",
      onAction: () => input.onOpenSection("bonds"),
    });
  }

  if (input.unpaidTaxAnchor > 0) {
    items.push({
      id: "unpaid-tax",
      tag: "Tax due",
      tone: "warning",
      summary: `${input.formatAmount(input.unpaidTaxAnchor)} in unpaid personal income tax.`,
      detail: "Deducted from net worth until settled.",
      actionLabel: "Taxes →",
      onAction: () => input.onOpenSection("taxes"),
    });
  }

  return items;
}
