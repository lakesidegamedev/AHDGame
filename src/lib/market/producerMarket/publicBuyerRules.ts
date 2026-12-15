/**
 * Funded government purchases: nothing created from nothing. The treasury
 * already pays each turn's slice of budget spending (treasuryTurn); the
 * commodity share of that outlay is the public buyer's funding, replacing the
 * separate unfunded demand leg.
 *
 * Pure: budgets and weights in, per-country funding and purchase lines out.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { govtSpendForCategory, GOVT_SPEND_CATEGORY_ALIASES } from "@/lib/constants/commodities";
import {
  GOVERNMENT_COMMODITY_DEMAND,
  type GovernmentDemandRow,
} from "@/lib/market/governmentCommodityDemand";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";

export interface PublicBuyerBudget {
  countryId: string;
  /** Annual spending by category, native currency (federalBudget.spending.byCategory). */
  byCategory: Parameters<typeof govtSpendForCategory>[0];
  plannedEconomy: boolean;
  /** Relative state weights (e.g. GDP) for local-service purchases. */
  stateWeights: ReadonlyMap<string, number>;
  /**
   * Plant economy's share of the country's GDP (0 to 1). Budgets are sized for
   * the whole national economy; the plant market is a slice of it, so only that
   * slice of each line is spent here. Without it a budget buys millions of
   * times what the plants can make.
   */
  plantShare: number;
}

export interface PublicPurchaseLine {
  commodity: CommodityType;
  /** "world", "state:<id>", or "country:<id>". */
  book: string;
  /** Optional state tag so country-book freight orders clear local state sellers first. */
  stateId?: string;
  /**
   * Spend amount in the clearing engine's unit (anchor across `producerTurnDemand.ts`:
   * `publicBuyerFunding` receives FX-converted anchor budgets, and `investmentBuyerFunding`
   * / `groupAdvisoryBuyerFunding` pass anchor directly; keep unit consistent before merging).
   */
  amountLocal: number;
}

/** One budget line's purchase of one good, before lines for the same good and book are merged. */
export interface PublicBudgetLinePurchase {
  /** Budget category key the money came from. */
  category: string;
  commodity: CommodityType;
  book: string;
  stateId?: string;
  amountLocal: number;
}

export function publicBuyerFunding(
  budgets: readonly PublicBuyerBudget[],
  turnsPerYear: number,
  /** Purchase rows to fund; defaults to GOVERNMENT_COMMODITY_DEMAND. */
  rows: readonly GovernmentDemandRow[] = GOVERNMENT_COMMODITY_DEMAND
): {
  countryId: string;
  fundingLocal: number;
  lines: PublicPurchaseLine[];
  /** The same money before merging, so each budget line's goods can be shown. */
  byBudgetLine: PublicBudgetLinePurchase[];
}[] {
  if (!Number.isFinite(turnsPerYear) || turnsPerYear <= 0)
    throw new Error("Invalid turns per year");
  return [...budgets]
    .sort((a, b) => (a.countryId < b.countryId ? -1 : 1))
    .map((b) => {
      const byBudgetLine: PublicBudgetLinePurchase[] = [];
      const share = Number.isFinite(b.plantShare) ? Math.min(1, Math.max(0, b.plantShare)) : 0;
      for (const { category, aliases, commodity, plantSliceFraction, plannedOnly } of rows) {
        if (plannedOnly && !b.plannedEconomy) continue;
        const annual = govtSpendForCategory(
          b.byCategory,
          aliases ?? GOVT_SPEND_CATEGORY_ALIASES[category] ?? [category]
        );
        const perTurn = (annual / turnsPerYear) * share * plantSliceFraction;
        if (!(perTurn > 0)) continue;
        if (!isStateScopedCommodity(commodity)) {
          byBudgetLine.push({ category, commodity, book: "world", amountLocal: perTurn });
          continue;
        }
        const weights = [...b.stateWeights].filter(([, w]) => Number.isFinite(w) && w > 0);
        const total = weights.reduce((s, [, w]) => s + w, 0);
        if (!(total > 0)) continue; // no state to deliver a local service in
        for (const [stateId, w] of weights.sort(([a], [c]) => (a < c ? -1 : 1)))
          byBudgetLine.push({
            category,
            commodity,
            book: `state:${stateId}`,
            amountLocal: (perTurn * w) / total,
          });
      }
      // Several budget lines can buy the same good; a buyer orders it once per book.
      const merged = new Map<string, PublicPurchaseLine>();
      for (const l of byBudgetLine) {
        const key = `${l.commodity}|${l.book}`;
        const line = merged.get(key) ?? { commodity: l.commodity, book: l.book, amountLocal: 0 };
        line.amountLocal += l.amountLocal;
        merged.set(key, line);
      }
      const lines = [...merged.values()];
      return {
        countryId: b.countryId,
        fundingLocal: lines.reduce((s, l) => s + l.amountLocal, 0),
        lines,
        byBudgetLine,
      };
    });
}

/**
 * Budget lines that are pure transfers (social security, welfare and pensions,
 * each its own spending.byCategory key) are household income.
 * The treasury already deducts them each turn and, with no household wallets,
 * the money landed nowhere. Here the same amount is the households' funding:
 * the country's slice is shared across its state household wallets by weight.
 *
 * The plant economy is a slice of each country's economy, so the budget line
 * is scaled by the plant economy's share of that country's GDP, which keeps
 * transfers in the same proportion to plant-economy wages as the budget has to
 * the whole economy.
 *
 * Pure: budgets, shares and weights in, per-wallet amounts out (anchor per turn).
 */
const HOUSEHOLD_TRANSFER_CATEGORIES = ["socialSecurity", "welfare", "pensions"] as const;

/** Opt-in extended federal transfer keys enabled only when `producerStateBudgetsStage >= 1`. */
export const EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES = [
  "social",
  "socialServices",
  "unemployment",
  "directPayments",
  "ubi",
] as const;

/** Annual transfer spending: the SUM of the transfer lines (not the first alias found). */
export function householdTransferAnnual(
  byCategory: Record<string, number> | undefined | null,
  extraCategories?: readonly string[]
): number {
  let total = 0;
  for (const key of HOUSEHOLD_TRANSFER_CATEGORIES) total += govtSpendForCategory(byCategory, [key]);
  if (extraCategories) {
    for (const key of extraCategories) total += govtSpendForCategory(byCategory, [key]);
  }
  return total;
}

export function householdTransferFunding(
  budgets: ReadonlyArray<{
    countryId: string;
    stateId?: string;
    byCategory: Parameters<typeof govtSpendForCategory>[0];
  }>,
  wallets: ReadonlyArray<{ accountId: string; countryId: string; stateId: string }>,
  stateWeightsByCountry: ReadonlyMap<string, ReadonlyMap<string, number>>,
  plantShareByCountry: ReadonlyMap<string, number>,
  turnsPerYear: number,
  extraCategories?: readonly string[]
): { walletId: string; countryId: string; amount: number }[] {
  if (!Number.isFinite(turnsPerYear) || turnsPerYear <= 0)
    throw new Error("Invalid turns per year");
  const out: { walletId: string; countryId: string; amount: number }[] = [];
  for (const b of [...budgets].sort((a, c) =>
    a.countryId !== c.countryId
      ? a.countryId < c.countryId
        ? -1
        : 1
      : (a.stateId ?? "") < (c.stateId ?? "")
        ? -1
        : 1
  )) {
    const share = plantShareByCountry.get(b.countryId) ?? 0;
    const perTurn =
      (householdTransferAnnual(b.byCategory, extraCategories) / turnsPerYear) *
      (Number.isFinite(share) ? Math.max(0, Math.min(1, share)) : 0);
    if (!(perTurn > 0)) continue;
    const own = b.stateId
      ? wallets.filter((w) => w.countryId === b.countryId && w.stateId === b.stateId)
      : wallets.filter((w) => w.countryId === b.countryId);
    if (own.length === 0) continue;
    const weights = stateWeightsByCountry.get(b.countryId);
    const weightOf = (w: { stateId: string }) => {
      const v = weights?.get(w.stateId);
      return Number.isFinite(v) && (v as number) > 0 ? (v as number) : 0;
    };
    const total = own.reduce((sum, w) => sum + weightOf(w), 0);
    for (const w of [...own].sort((a, c) => (a.accountId < c.accountId ? -1 : 1))) {
      const walletShare = total > 0 ? weightOf(w) / total : 1 / own.length;
      const amount = perTurn * walletShare;
      if (amount > 0) out.push({ walletId: w.accountId, countryId: b.countryId, amount });
    }
  }
  return out;
}
