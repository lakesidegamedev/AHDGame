/**
 * Corporate specialization rewards sectors in the company's chosen industries.
 * corporateFocusRevenueRollout phases in a new share of paid sales over 48 turns.
 */
export const SECTOR_TYPE_MATCH_BONUS = 5;
export const SECTOR_TYPE_SECONDARY_MATCH_BONUS = 2.5;
export const SECTOR_TYPE_MISMATCH_PENALTY = -15;

export const CORPORATE_FOCUS_REVENUE_TURNS = 48;

export interface CorporateFocusRevenueRollout {
  targetPp: number;
  progress: number;
}

export function corporateFocusRevenueRollout(input: {
  sectorType: string;
  primaryType: string;
  secondaryType?: string | null;
  startTurn?: number;
  turn: number;
}): CorporateFocusRevenueRollout | undefined {
  const { startTurn, turn, sectorType, primaryType, secondaryType } = input;
  if (
    startTurn === undefined ||
    !Number.isSafeInteger(startTurn) ||
    startTurn < 0 ||
    turn < startTurn
  )
    return undefined;
  const targetPp = sectorType === primaryType ? 15 : sectorType === secondaryType ? 5 : -25;
  return {
    targetPp,
    progress: Math.min(1, (turn - startTurn + 1) / CORPORATE_FOCUS_REVENUE_TURNS),
  };
}

export function getSectorTypeMatchModifier(
  sectorType: string,
  corporationType: string,
  secondaryType?: string | null
): number {
  if (sectorType === corporationType) return SECTOR_TYPE_MATCH_BONUS;
  if (secondaryType && sectorType === secondaryType) return SECTOR_TYPE_SECONDARY_MATCH_BONUS;
  return SECTOR_TYPE_MISMATCH_PENALTY;
}

/** Preserve the payroll basis from before the operating specialization buff. */
export function specializationPayrollModifier(
  sectorType: string,
  corporationType: string,
  secondaryType?: string | null
): number {
  if (sectorType === corporationType) return 5;
  if (secondaryType && sectorType === secondaryType) return 2.5;
  return SECTOR_TYPE_MISMATCH_PENALTY;
}

export function specializationMaintenance(input: {
  revenue: number;
  operatingMargin: number;
  payrollMargin: number;
}): { payrollBasis: number; operatingSaving: number } {
  const payrollBasis = input.revenue * (1 - input.payrollMargin / 100);
  const operatingBasis = input.revenue * (1 - input.operatingMargin / 100);
  return { payrollBasis, operatingSaving: payrollBasis - operatingBasis };
}
