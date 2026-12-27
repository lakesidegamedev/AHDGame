import type { Db } from "mongodb";
import { seedCountryBudgets } from "./seedCountryBudgets";

/**
 * Seeds Saudi Arabia's `2027-default` national budget, regional budgets, and
 * sovereign issuer corporation. No-ops for pre-2027 presets.
 */
export async function seedSaBudgets(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (preset !== "2027-default") return;
  return seedCountryBudgets(db, reset, log, preset, {
    countryId: "SA",
    fiscalYearFallback: 2027,
    skipWithoutNationalBudget: true,
  });
}
