/** Whether a temporary tax order is still what sets the live rate. */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { GovernorExecutiveOrder } from "@/lib/db/types/governorExecutiveOrder";
import type { LegislationType } from "@/lib/db/types/legislation";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import {
  INCOME_TAX_KEYS,
  INCOME_TIERS,
  incomeTaxRate,
  incomeTierForTaxKey,
} from "@/lib/budget/rules/incomeTaxTiers";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";

type Rates = Record<string, number | undefined>;

const RATE_TOLERANCE_PP = 0.001;

/**
 * True when the rate is at, or still phasing in toward, the figure the order set.
 * Unknown rates count as in force: there is nothing newer to protect.
 */
export function orderRateStillInForce(
  taxType: string,
  rateAfter: number,
  rates: Rates | undefined,
  pending?: Rates
): boolean {
  if (!rates) return true;
  // A large move ramps over several turns, so the pending figure is the enacted one.
  const enacted: Rates = { ...rates, ...pending };
  const matches = (rate: number | undefined) =>
    rate === undefined || Math.abs(rate - rateAfter) <= RATE_TOLERANCE_PP;
  // The all-incomes tax writes every tier, so a newer law on any one tier replaces it.
  if (taxType === "incomeTax")
    return INCOME_TIERS.every((tier) =>
      matches(enacted[INCOME_TAX_KEYS[tier]] ?? enacted.incomeTax)
    );
  const tier = incomeTierForTaxKey(taxType);
  return matches(tier ? incomeTaxRate(enacted, tier) : enacted[taxType]);
}

/**
 * An order and a law can set the same rate through different policies (one income
 * tier against all of them), so the policy row alone cannot show a newer law. Ending
 * an order must leave that law's rate alone.
 */
export async function orderTaxStillInForce(
  db: Db,
  order: GovernorExecutiveOrder,
  legislationType: Pick<LegislationType, "taxSlider" | "taxRateChange">
): Promise<boolean> {
  const change = legislationType.taxRateChange ?? legislationType.taxSlider;
  if (!change || order.taxRateAfter === undefined) return true;
  if (change.scope === "federal") {
    const budget = await federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(order.countryId) },
      { projection: { taxRates: 1, taxRatePhaseIn: 1 } }
    );
    return orderRateStillInForce(
      change.taxType,
      order.taxRateAfter,
      budget?.taxRates as Rates | undefined,
      budget?.taxRatePhaseIn as Rates | undefined
    );
  }
  const budget = await stateBudgetsCollection(db).findOne(
    { _id: order.stateId, countryId: order.countryId.toUpperCase() as CountryId },
    { projection: { taxRates: 1 } }
  );
  return orderRateStillInForce(
    change.taxType,
    order.taxRateAfter,
    budget?.taxRates as Rates | undefined
  );
}
