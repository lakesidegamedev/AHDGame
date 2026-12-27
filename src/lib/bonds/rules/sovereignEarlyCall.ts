import { federalSurplus, type SurplusInputs } from "@/lib/budget/federalSurplus";
import { freeTreasuryCash } from "./sovereignCash";

/** Cash buffer kept in treasury after early sovereign calls (share of annual GDP). */
export const SOVEREIGN_EARLY_CALL_MIN_CASH_GDP_RATIO = 0.25;
/** Above this cash-to-GDP ratio, call highest-coupon bonds even with a narrow rate spread. */
export const SOVEREIGN_EARLY_CALL_EXCESS_CASH_GDP_RATIO = 0.5;
/** Minimum coupon premium above the marginal rate when cash is between the reserve and excess bands. */
export const SOVEREIGN_EARLY_CALL_MIN_RATE_SPREAD_PP = 1.0;
/** Minimum turns a sovereign bond must remain outstanding before automatic early call (2 years). */
export const SOVEREIGN_EARLY_CALL_MIN_AGE_TURNS = 96;
/** Minimum turns remaining before scheduled maturity to warrant an early call (1 year). */
export const SOVEREIGN_EARLY_CALL_MIN_REMAINING_TURNS = 48;
/** Cap on bonds called per country per turn so repayments pace smoothly. */
export const SOVEREIGN_EARLY_CALL_MAX_BONDS_PER_COUNTRY = 2;

export interface SovereignEarlyCallCandidate {
  id: string;
  totalIssued: number;
  couponRate: number;
  issuedAtTurn: number;
  maturityTurn: number;
  matured: boolean;
  defaulted: boolean;
  hasMaturityClaim: boolean;
  restructureHaircutPercent?: number | null;
}

export interface SovereignEarlyCallInput extends SurplusInputs {
  turn: number;
  availableCashLocal: number | undefined;
  bankSovereignClaims?: readonly { amountLocal?: number }[];
  dueMaturityCashLocal: number;
  annualGdpLocal: number;
  marginalCouponRate: number;
  imfBailoutActive?: boolean;
  candidates: readonly SovereignEarlyCallCandidate[];
}

/**
 * Pick seasoned, high-coupon sovereign bonds a cash-rich treasury can safely
 * retire at par this turn without breaching bank-claim reserves, due
 * maturities, a quarterly deficit buffer, or the 25% GDP cash floor.
 */
export function selectEarlyCallSovereignBonds(input: SovereignEarlyCallInput): string[] {
  if (input.imfBailoutActive) return [];
  if (!Number.isFinite(input.annualGdpLocal) || input.annualGdpLocal <= 0) return [];
  if (!Number.isFinite(input.marginalCouponRate)) return [];

  const freeCash = freeTreasuryCash(input.availableCashLocal, input.bankSovereignClaims);
  const dueCash = Math.max(
    0,
    Number.isFinite(input.dueMaturityCashLocal) ? input.dueMaturityCashLocal : 0
  );
  const deficitBuffer =
    Number.isFinite(input.revenue?.total) && Number.isFinite(input.spending?.total)
      ? Math.max(0, -federalSurplus(input)) / 4
      : 0;
  const cashAfterCommitments = freeCash - dueCash - deficitBuffer;
  const reserveLocal = input.annualGdpLocal * SOVEREIGN_EARLY_CALL_MIN_CASH_GDP_RATIO;
  let remainingExcess = cashAfterCommitments - reserveLocal;
  if (!Number.isFinite(remainingExcess) || remainingExcess <= 0) return [];

  const forcePaydown =
    cashAfterCommitments >= input.annualGdpLocal * SOVEREIGN_EARLY_CALL_EXCESS_CASH_GDP_RATIO;

  const eligible = input.candidates
    .filter((bond) => {
      if (bond.matured || bond.defaulted || bond.hasMaturityClaim) return false;
      if (bond.restructureHaircutPercent != null && bond.restructureHaircutPercent !== 0) {
        return false;
      }
      if (!Number.isFinite(bond.totalIssued) || bond.totalIssued <= 0) return false;
      if (!Number.isFinite(bond.couponRate)) return false;
      if (input.turn - bond.issuedAtTurn < SOVEREIGN_EARLY_CALL_MIN_AGE_TURNS) return false;
      if (bond.maturityTurn - input.turn < SOVEREIGN_EARLY_CALL_MIN_REMAINING_TURNS) return false;
      return (
        forcePaydown ||
        bond.couponRate >= input.marginalCouponRate + SOVEREIGN_EARLY_CALL_MIN_RATE_SPREAD_PP
      );
    })
    .sort((a, b) => {
      if (b.couponRate !== a.couponRate) return b.couponRate - a.couponRate;
      if (b.maturityTurn !== a.maturityTurn) return b.maturityTurn - a.maturityTurn;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const selected: string[] = [];
  for (const bond of eligible) {
    if (selected.length >= SOVEREIGN_EARLY_CALL_MAX_BONDS_PER_COUNTRY) break;
    if (bond.totalIssued > remainingExcess) continue;
    selected.push(bond.id);
    remainingExcess -= bond.totalIssued;
  }
  return selected;
}
