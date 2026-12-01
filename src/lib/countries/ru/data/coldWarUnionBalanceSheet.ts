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
