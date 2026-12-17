import { netSovereignIssuance, type FundedTreasuries } from "@/lib/bonds/rules/sovereignCash";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { loadResetTreasuryCashTargets } from "@/lib/resetFinance/treasuryTarget";
import type { FederalBudget } from "@/lib/db/types/budget";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  calculateQuarterlyIssuanceAmount,
  calculateSovereignRolloverAmount,
  getNationalBudgetId,
} from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

export const issuanceBudgetProjection = {
  surplus: 1,
  "revenue.total": 1,
  "spending.total": 1,
  treasuryCashLocal: 1,
  "bankSovereignClaims.amountLocal": 1,
} as const;

export async function computeRequiredIssuance(
  db: Db,
  countryCode: string,
  turn: number
): Promise<number> {
  // Reject country codes not in COUNTRY_CONFIGS so getNationalBudgetId
  // doesn't crash on an unknown id. Treats unknown codes as zero issuance.
  if (!COUNTRY_CONFIGS[countryCode as CountryId]) return 0;

  const budgetId = getNationalBudgetId(countryCode as CountryId);
  const budget = await federalBudgetCollection(db).findOne(
    { _id: budgetId },
    { projection: issuanceBudgetProjection }
  );
  if (!budget) return 0;

  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { treasuryCashLedgerEnabled: 1 } }
  );
  const funded = config?.treasuryCashLedgerEnabled === true;
  const [rollover, targets] = await Promise.all([
    calculateSovereignRolloverAmount(db, countryCode as CountryId, turn),
    funded ? loadResetTreasuryCashTargets(db, [countryCode]) : undefined,
  ]);
  return requiredIssuanceForBudget(budget, rollover, countryCode, {
    treasuryCashLedgerEnabled: funded,
    resetTreasuryTargets: targets,
  });
}

export function requiredIssuanceForBudget(
  budget: FederalBudget,
  rollover: number,
  country: string,
  accounting?: FundedTreasuries
): number {
  const surplus =
    budget.revenue && budget.spending ? federalSurplus(budget) : (budget.surplus ?? 0);
  const gross = requiredIssuanceFrom(surplus, rollover);
  return netSovereignIssuance(gross, budget, country, accounting);
}

/** Gross funding need for models that supply a projected surplus without a cash account. */
export function requiredIssuanceFrom(surplus: number | undefined, rolloverAmount: number): number {
  return calculateQuarterlyIssuanceAmount(-(surplus ?? 0)) + rolloverAmount;
}
