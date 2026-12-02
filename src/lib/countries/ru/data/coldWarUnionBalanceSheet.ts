import {
  buildInitializedNationalBudgetSeed,
  getNationalBudgetSeedConfigsForPreset,
} from "@/lib/seeds/reference/budgets";
import { buildAuthoredColdWarEconomicSnapshot } from "./coldWarAuthoredEconomicSnapshot";
import type { ColdWarRepublicPreset } from "./coldWarRepublicPresets";

/** Prepare one Union opening balance sheet from the common-currency seed stocks. */
export function buildColdWarUnionBalanceSheet(preset: ColdWarRepublicPreset) {
  const snapshot = buildAuthoredColdWarEconomicSnapshot(preset);
  const union = snapshot.sourceBudgets.find((row) => row.countryId === "RU");
  if (!union) throw new Error("Missing Union budget");
  const principal = snapshot.sourceBudgets.reduce((sum, row) => sum + row.debt.principal, 0);
  const ceiling = snapshot.sourceBudgets.reduce((sum, row) => sum + row.debt.ceiling, 0);
  return {
    population: snapshot.population,
    gdp: snapshot.nationalGdp,
    treasuryBalance: -principal,
    debt: { ...union.debt, principal, ceiling },
  };
}

/** The opening Union budget uses USSR policy and its authored 1953 cash amounts. */
export function buildColdWarUnionOpeningBudget(preset: ColdWarRepublicPreset) {
  const union = getNationalBudgetSeedConfigsForPreset(preset).find((row) => row.countryId === "RU");
  if (!union) throw new Error("Missing Union budget config");
  const { gdp, population, debt } = buildColdWarUnionBalanceSheet(preset);
  return buildInitializedNationalBudgetSeed(preset, { ...union, gdp, population, debt });
}
