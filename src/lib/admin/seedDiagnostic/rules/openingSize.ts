import { nppOpeningUnits } from "@/lib/admin/seed/rules/nppOpeningSize";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

export interface OpeningSectorRow {
  lane: OperatingSectorType;
  capacityUnits: number;
}

/**
 * Lanes whose opening private sectors differ from the standard opening size.
 * Plain data in, plain data out; the caller selects the rows that were opened
 * on the standard strategy.
 */
export function openingSizeDeviations(
  rows: readonly OpeningSectorRow[],
  tolerance = 1e-6,
  allowedMultipliers: readonly number[] = [1]
): Array<{ lane: OperatingSectorType; expected: number; actual: number }> {
  const out: Array<{ lane: OperatingSectorType; expected: number; actual: number }> = [];
  const multipliers = allowedMultipliers.length > 0 ? allowedMultipliers : [1];
  for (const row of rows) {
    const base = nppOpeningUnits(row.lane);
    const matches = multipliers.some((multiplier) => {
      const target = base * multiplier;
      return Math.abs(row.capacityUnits - target) <= tolerance * Math.max(1, target);
    });
    if (!matches) {
      out.push({ lane: row.lane, expected: base * multipliers[0]!, actual: row.capacityUnits });
    }
  }
  return out;
}
