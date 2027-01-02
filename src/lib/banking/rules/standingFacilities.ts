import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { DISCOUNT_WINDOW_SPREAD_PP } from "@/lib/banking/rules/discountWindow";
import { PRIME_RATE_CEILING } from "@/lib/db/types/centralBank";

/**
 * Standing central-bank rate facilities and corridor bounds controlled by the chair:
 * - IORB (Interest on Reserve Balances) paid to commercial banks on vault cash reserves.
 * - Discount Window penalty spread over prime.
 * - Regulation Q deposit and lending rate offset corridors relative to prime.
 */

export const IORB_MAX_RATE_PERCENT = PRIME_RATE_CEILING;
export const IORB_RATE_STEP = 0.25;

export const DISCOUNT_WINDOW_SPREAD_MIN_PP = 0.5;
export const DISCOUNT_WINDOW_SPREAD_MAX_PP = 8.0;

export const REG_Q_DEPOSIT_MIN_BOUND = -8.0;
export const REG_Q_DEPOSIT_MAX_BOUND = 4.0;
export const REG_Q_LENDING_MIN_BOUND = 0.0;
export const REG_Q_LENDING_MAX_BOUND = 15.0;

export interface CorridorBounds {
  minOffset: number;
  maxOffset: number;
}

/** Shift the upper lending-rate corridor bound by a legislated usury-cap offset (pp). */
export function applyLendingCapOffset(
  corridor: CorridorBounds,
  lendingCapOffsetPp = 0
): CorridorBounds {
  const offset =
    typeof lendingCapOffsetPp === "number" && Number.isFinite(lendingCapOffsetPp)
      ? lendingCapOffsetPp
      : 0;
  if (offset === 0) return corridor;
  const minBound = corridor.minOffset + 1;
  const shifted = Math.max(
    minBound,
    Math.min(REG_Q_LENDING_MAX_BOUND, corridor.maxOffset + offset)
  );
  return {
    minOffset: corridor.minOffset,
    maxOffset: Math.round(shifted * 100) / 100,
  };
}

export function resolveDiscountWindowSpreadPp(override: number | null | undefined): number {
  if (typeof override !== "number" || !Number.isFinite(override)) {
    return DISCOUNT_WINDOW_SPREAD_PP;
  }
  return Math.max(DISCOUNT_WINDOW_SPREAD_MIN_PP, Math.min(DISCOUNT_WINDOW_SPREAD_MAX_PP, override));
}

export function effectiveDiscountWindowRate(
  primeRate: number,
  spreadOverride?: number | null
): number {
  const prime = Number.isFinite(primeRate) ? primeRate : 0;
  return Math.max(0, prime + resolveDiscountWindowSpreadPp(spreadOverride));
}

export function resolveIorbRatePercent(
  iorbRate: number | null | undefined,
  primeRate: number
): number {
  if (typeof iorbRate !== "number" || !Number.isFinite(iorbRate) || iorbRate <= 0) return 0;
  const ceiling = Math.min(
    IORB_MAX_RATE_PERCENT,
    Math.max(0, Number.isFinite(primeRate) ? primeRate : 0)
  );
  return Math.min(ceiling, iorbRate);
}

/** Per-turn IORB cash credit paid on a chartered bank's vault cash reserves. */
export function computeIorbTurnPayout(cashReserves: number, iorbRatePercent: number): number {
  if (!Number.isFinite(cashReserves) || cashReserves <= 0) return 0;
  if (!Number.isFinite(iorbRatePercent) || iorbRatePercent <= 0) return 0;
  const raw = (cashReserves * (iorbRatePercent / 100)) / TURNS_PER_YEAR;
  return Math.round(raw * 100) / 100;
}

/**
 * Policy tightening impulse (pp) when IORB is elevated near prime:
 * paying high risk-free interest on reserves raises the floor under bank rates
 * and dampens aggressive credit creation.
 */
export function computeIorbMacroTighteningPp(iorbRate: number, primeRate: number): number {
  if (!Number.isFinite(iorbRate) || iorbRate <= 0) return 0;
  const effectiveIorb = resolveIorbRatePercent(iorbRate, primeRate);
  // Up to -0.50 pp disinflationary floor-rate drag when IORB sits at a high real/nominal level.
  return -Math.min(0.5, effectiveIorb * 0.06);
}

export function validateStandingFacilityUpdate(input: {
  primeRate: number;
  iorbRate?: number | null;
  discountWindowSpreadPp?: number | null;
  regQDepositCorridor?: CorridorBounds | null;
  regQLendingCorridor?: CorridorBounds | null;
}): { ok: true } | { ok: false; error: string } {
  const maxIorb = Math.min(IORB_MAX_RATE_PERCENT, Math.max(0, input.primeRate));
  if (input.iorbRate !== undefined && input.iorbRate !== null) {
    if (!Number.isFinite(input.iorbRate) || input.iorbRate < 0 || input.iorbRate > maxIorb + 1e-9) {
      return {
        ok: false,
        error: `IORB rate must be between 0% and the prime rate (${maxIorb.toFixed(2)}%).`,
      };
    }
  }

  if (input.discountWindowSpreadPp !== undefined && input.discountWindowSpreadPp !== null) {
    if (
      !Number.isFinite(input.discountWindowSpreadPp) ||
      input.discountWindowSpreadPp < DISCOUNT_WINDOW_SPREAD_MIN_PP ||
      input.discountWindowSpreadPp > DISCOUNT_WINDOW_SPREAD_MAX_PP
    ) {
      return {
        ok: false,
        error: `Discount window spread must be between ${DISCOUNT_WINDOW_SPREAD_MIN_PP} pp and ${DISCOUNT_WINDOW_SPREAD_MAX_PP} pp.`,
      };
    }
  }

  if (input.regQDepositCorridor !== undefined && input.regQDepositCorridor !== null) {
    const { minOffset, maxOffset } = input.regQDepositCorridor;
    if (
      !Number.isFinite(minOffset) ||
      !Number.isFinite(maxOffset) ||
      minOffset < REG_Q_DEPOSIT_MIN_BOUND ||
      maxOffset > REG_Q_DEPOSIT_MAX_BOUND ||
      minOffset >= maxOffset
    ) {
      return {
        ok: false,
        error: `Deposit corridor must lie within ${REG_Q_DEPOSIT_MIN_BOUND} pp to +${REG_Q_DEPOSIT_MAX_BOUND} pp with min < max.`,
      };
    }
  }

  if (input.regQLendingCorridor !== undefined && input.regQLendingCorridor !== null) {
    const { minOffset, maxOffset } = input.regQLendingCorridor;
    if (
      !Number.isFinite(minOffset) ||
      !Number.isFinite(maxOffset) ||
      minOffset < REG_Q_LENDING_MIN_BOUND ||
      maxOffset > REG_Q_LENDING_MAX_BOUND ||
      minOffset >= maxOffset
    ) {
      return {
        ok: false,
        error: `Lending corridor must lie within +${REG_Q_LENDING_MIN_BOUND} pp to +${REG_Q_LENDING_MAX_BOUND} pp with min < max.`,
      };
    }
  }

  return { ok: true };
}
