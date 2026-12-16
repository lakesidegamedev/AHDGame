import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

/**
 * Macro broad-money and credit-channel transmission for commercial bank reserve requirements.
 * Connects the chair's statutory reserve ratio to aggregate credit creation and CPI pressure
 * even while most broad money still lives in `externalBroadMoney`.
 */

/** Max annualized broad-money growth drag/boost from reserve-requirement stance (% per year). */
export const MAX_RESERVE_MACRO_ANNUAL_M2_SHIFT_PCT = 8.0;
/** Max direct credit-channel CPI pressure from reserve requirements (pp). */
export const MAX_RESERVE_INFLATION_PRESSURE_PP = 1.5;

export interface ReserveMacroEffect {
  /** Signed difference from era baseline reserve ratio (positive = tighter than baseline). */
  ratioDelta: number;
  /** Annualized broad-money credit shift (% per year): negative slows/drains M2, positive expands. */
  annualizedM2ShiftPct: number;
  /** Single-turn multiplicative rate applied to externalBroadMoney. */
  perTurnExternalBroadMoneyRate: number;
  /** Direct credit-channel CPI contribution (pp): negative cools inflation, positive stimulates. */
  inflationPressurePp: number;
}

/**
 * Compute macro credit & broad-money impact of setting `reserveRatio` relative to `baselineRatio`.
 * - Raising reserves above baseline (e.g., 10% -> 25%) contracts money-multiplier credit creation.
 * - Lowering reserves below baseline (e.g., 10% -> 5%) expands money-multiplier credit creation.
 */
export function computeReserveRequirementMacroEffect(
  reserveRatio: number,
  baselineRatio: number
): ReserveMacroEffect {
  const ratio = Number.isFinite(reserveRatio)
    ? Math.max(0.05, Math.min(0.95, reserveRatio))
    : baselineRatio;
  const base = Number.isFinite(baselineRatio) ? Math.max(0.05, Math.min(0.95, baselineRatio)) : 0.1;
  const ratioDelta = ratio - base;

  if (Math.abs(ratioDelta) < 1e-6) {
    return {
      ratioDelta: 0,
      annualizedM2ShiftPct: 0,
      perTurnExternalBroadMoneyRate: 0,
      inflationPressurePp: 0,
    };
  }

  // Raising reserves by +10pp (0.10 -> 0.20) slows annualized M2 creation by ~3.5%/yr
  // and applies ~-0.60 pp of credit tightening. Cuts below baseline act symmetrically at 0.8x.
  const annualShiftRaw = ratioDelta > 0 ? -ratioDelta * 35 : -ratioDelta * 28;
  const annualizedM2ShiftPct = Math.max(
    -MAX_RESERVE_MACRO_ANNUAL_M2_SHIFT_PCT,
    Math.min(MAX_RESERVE_MACRO_ANNUAL_M2_SHIFT_PCT, annualShiftRaw)
  );
  const perTurnExternalBroadMoneyRate = annualizedM2ShiftPct / 100 / TURNS_PER_YEAR;

  const inflationRaw = ratioDelta > 0 ? -ratioDelta * 6.0 : -ratioDelta * 4.5;
  const inflationPressurePp = Math.max(
    -MAX_RESERVE_INFLATION_PRESSURE_PP,
    Math.min(MAX_RESERVE_INFLATION_PRESSURE_PP, Math.round(inflationRaw * 100) / 100)
  );

  return {
    ratioDelta,
    annualizedM2ShiftPct: Math.round(annualizedM2ShiftPct * 100) / 100,
    perTurnExternalBroadMoneyRate,
    inflationPressurePp,
  };
}
