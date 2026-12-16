import { appropriationEffectStrength } from "./effectStrength";
import { programPercent, type FiscalSupply, type SupplyBudgetLine } from "./programFunding";

/** Freeze each priced law's share of the primary spending paid by this treasury. */
export function treasuryProgramEffects(
  lines: readonly SupplyBudgetLine[] | undefined,
  supply: FiscalSupply | undefined
): { programId: string; multiplier: number }[] {
  if (!supply || !lines?.length) return [];
  const byProgram = new Map<string, { baseline: number; adjustment: number }>();
  for (const line of lines) {
    if (!(line.annual > 0) || !Number.isFinite(line.annual)) continue;
    const amount = byProgram.get(line.programId) ?? { baseline: 0, adjustment: 0 };
    const percent = programPercent(supply, line.programId, line.protected);
    amount.baseline += line.annual;
    amount.adjustment += line.annual * ((percent - 100) / 100);
    byProgram.set(line.programId, amount);
  }
  const effects = [];
  for (const [programId, { baseline, adjustment }] of byProgram) {
    if (adjustment === 0) continue;
    effects.push({ programId, multiplier: appropriationEffectStrength(1 + adjustment / baseline) });
  }
  return effects;
}
