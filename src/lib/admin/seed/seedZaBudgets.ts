import type { Db } from "mongodb";
import { seedCountryBudgets } from "./seedCountryBudgets";

/**
 * Seeds South Africa's `2027-default` national budget, regional budgets, and
 * sovereign issuer corporation. No-ops for pre-2027 presets.
 */
export async function seedZaBudgets(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (preset !== "2027-default") return;
  return seedCountryBudgets(db, reset, log, preset, {
    countryId: "ZA",
    fiscalYearFallback: 2027,
    skipWithoutNationalBudget: true,
  });
}
