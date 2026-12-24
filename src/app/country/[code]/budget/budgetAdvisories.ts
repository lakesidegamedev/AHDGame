import type { CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import type { CountryId } from "@/lib/constants/countriesCore";

export interface BudgetAdvisoryInput {
  countryId: CountryId;
  isLive: boolean;
  isFinanceMinister: boolean;
  useVotingDocket: boolean;
  revenueTotal: number;
  spendingTotal: number;
  ratioGdp: number;
  debtPrincipal: number;
  debtCeiling: number;
  ceilingLabel: string;
  treasuryCashLedgerEnabled: boolean;
  treasuryCashLocal: number;
}

/**
 * Pure derivation of factual, non-blocking fiscal advisories for finance
 * ministers viewing live budgets. Returns `[]` for public viewers and
 * historical snapshots so read-only audiences are never shown fake action
 * prompts.
 */
export function buildBudgetAdvisories(input: BudgetAdvisoryInput): CountryAdvisoryItem[] {
  if (!input.isLive || !input.isFinanceMinister) return [];

  const items: CountryAdvisoryItem[] = [];
  const lower = input.countryId.toLowerCase();
  const balance = input.revenueTotal - input.spendingTotal;

  if (input.debtCeiling > 0 && input.debtPrincipal / input.debtCeiling >= 0.9) {
    const pct = (input.debtPrincipal / input.debtCeiling) * 100;
    items.push({
      id: "debt-ceiling",
      tag: "Debt ceiling",
      tone: "error",
      summary: `Debt is at ${pct.toFixed(1)}% of the ${input.ceilingLabel.toLowerCase()}.`,
      detail: "Optional: inspect maturity schedule and borrowing capacity before next rollover.",
      actionLabel: "Debt & credit →",
      href: "#budget-debt",
    });
  }

  if (input.treasuryCashLedgerEnabled && input.treasuryCashLocal < 0) {
    items.push({
      id: "negative-cash",
      tag: "Cash",
      tone: "warning",
      summary: "Treasury cash ledger is currently negative.",
      detail: "Check upcoming settlements and debt rollover terms.",
      actionLabel: "Debt & credit →",
      href: "#budget-debt",
    });
  }

  if (input.ratioGdp > 0) {
    const balancePct = (balance / input.ratioGdp) * 100;
    if (balancePct <= -3) {
      items.push({
        id: "budget-deficit",
        tag: "Deficit",
        tone: "warning",
        summary: `Budget deficit is ${balancePct.toFixed(1)}% of GDP.`,
        detail: "Optional: adjust taxes or appropriations if not running intentional stimulus.",
        actionLabel: input.useVotingDocket ? "Appropriations →" : "Authoring →",
        href: input.useVotingDocket
          ? `/country/${lower}/budget/appropriations`
          : "#budget-authoring",
      });
    }
  }

  return items;
}
