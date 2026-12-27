import type { Db } from "mongodb";
import { seedCountryBudgets } from "./seedCountryBudgets";

/**
 * Seeds independent Ukraine's `2027-default` national budget, regional budgets,
 * and sovereign issuer corporation. Cold-War `1953`/`1979` continue to use
 * `seedEasternBlocBudget`.
 */
export async function seedUkrBudgets(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (preset !== "2027-default") return;
  return seedCountryBudgets(db, reset, log, preset, {
    countryId: "UKR",
    fiscalYearFallback: 2027,
    skipWithoutNationalBudget: true,
  });
}
