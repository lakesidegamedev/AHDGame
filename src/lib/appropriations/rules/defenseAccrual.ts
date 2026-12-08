import { programPercent, type FiscalSupply, type SupplyBudgetLine } from "./programFunding";
import { usAnnualSecurityProgram, usAppropriationForProgram } from "./usAppropriations";

// Foreign affairs and civil preparedness share a legacy budget category with defense.
// Only the military share of those receipts is deposited in the procurement account.
export function fundedDefenseAccrualBase(
  annual: number,
  lines: readonly SupplyBudgetLine[] | undefined,
  supply: FiscalSupply | undefined
): number {
  if (!supply?.usFederal || !lines?.length) return annual;
  let funded = annual;
  for (const line of lines) {
    if (line.category !== "defense" || !usAnnualSecurityProgram(line.programId)) continue;
    const authorized = Math.max(0, line.annual);
    const rate =
      usAppropriationForProgram(line.programId) === "defense"
        ? programPercent(supply, line.programId, false)
        : 0;
    funded += (authorized * (rate - 100)) / 100;
  }
  return Math.max(0, funded);
}
