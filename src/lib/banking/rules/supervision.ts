import type { BankCharter } from "@/lib/db/types/bank";
import {
  bankEquity,
  cashBackedDeposits,
  requiredReserves,
  type BalanceSheetOptions,
} from "@/lib/banking/rules/balanceSheet";
import { MIN_CAPITAL_RATIO } from "@/lib/banking/rules/capitalAdequacy";

/**
 * Pure banking supervision rules: Prompt Corrective Action (PCA) enforcement orders,
 * targeted liquidity eligibility, supervisory stress tests, and receivership gates.
 */

export interface SupervisoryOrder {
  /** Blocks upstreaming cash and automatic profit sweeps to the parent corporation. */
  dividendFreeze?: boolean;
  /** Scales allowable new lending headroom in [0, 1]. 0 freezes new lending; null lifts the cap. */
  lendingCapFraction?: number | null;
  /** Optional ceiling on the bank's deposit offset (pp vs prime) to curb reckless rate chasing. */
  maxDepositOffset?: number | null;
  imposedBy?: string;
  imposedAtTurn?: number;
  reason?: string;
}

/** Max targeted central-bank emergency liquidity as a fraction of a bank's deposits. */
export const TARGETED_LIQUIDITY_MAX_DEPOSIT_FRACTION = 0.5;

export function hasActiveSupervisoryRestrictions(
  order: SupervisoryOrder | null | undefined
): boolean {
  if (!order) return false;
  return (
    order.dividendFreeze === true ||
    (typeof order.lendingCapFraction === "number" && order.lendingCapFraction < 1) ||
    typeof order.maxDepositOffset === "number"
  );
}

export function isDividendFrozenBySupervisor(
  charter: Pick<BankCharter, "supervisoryOrder"> | null | undefined
): boolean {
  return charter?.supervisoryOrder?.dividendFreeze === true;
}

/** Apply supervisory lending cap multiplier to raw lendable headroom. */
export function applySupervisoryLendingCap(
  rawHeadroom: number,
  order: SupervisoryOrder | null | undefined
): number {
  const safeHeadroom = Number.isFinite(rawHeadroom) && rawHeadroom > 0 ? rawHeadroom : 0;
  const cap = order?.lendingCapFraction;
  if (typeof cap !== "number" || !Number.isFinite(cap)) return safeHeadroom;
  const clamped = Math.max(0, Math.min(1, cap));
  return safeHeadroom * clamped;
}

export function validateSupervisoryOrderInput(input: {
  dividendFreeze?: boolean;
  lendingCapFraction?: number | null;
  maxDepositOffset?: number | null;
}): { ok: true } | { ok: false; error: string } {
  if (input.lendingCapFraction !== undefined && input.lendingCapFraction !== null) {
    if (
      !Number.isFinite(input.lendingCapFraction) ||
      input.lendingCapFraction < 0 ||
      input.lendingCapFraction > 1
    ) {
      return { ok: false, error: "Lending cap fraction must be between 0 (freeze) and 1 (full)." };
    }
  }
  if (input.maxDepositOffset !== undefined && input.maxDepositOffset !== null) {
    if (
      !Number.isFinite(input.maxDepositOffset) ||
      input.maxDepositOffset < -8 ||
      input.maxDepositOffset > 4
    ) {
      return { ok: false, error: "Max deposit offset must be between -8 pp and +4 pp." };
    }
  }
  return { ok: true };
}

export function maxTargetedLiquidityForBank(
  charter: Pick<
    BankCharter,
    "totalDeposits" | "npcDeposits" | "playerDeposits" | "cbLiquidityAdvanceDebt"
  >,
  options: BalanceSheetOptions = {}
): number {
  const depositBase = Math.max(charter.totalDeposits ?? 0, cashBackedDeposits(charter, options));
  const cap = Math.floor(depositBase * TARGETED_LIQUIDITY_MAX_DEPOSIT_FRACTION);
  const existing = Math.max(0, charter.cbLiquidityAdvanceDebt ?? 0);
  return Math.max(0, cap - existing);
}

/**
 * Gate for chair-initiated receivership / charter revocation.
 * Admins may always intervene; non-admin chairs may only revoke a distressed bank
 * (undercapitalized, red solvency band, or active panic run).
 */
export function canChairRevokeBankCharter(input: {
  isAdmin: boolean;
  charter: Pick<BankCharter, "status" | "capitalStanding" | "warningBand" | "panicTurns">;
}): { ok: true } | { ok: false; reason: string } {
  if (input.charter.status !== "active") {
    return { ok: false, reason: "Charter is already inactive." };
  }
  if (input.isAdmin) return { ok: true };

  const distressed =
    input.charter.capitalStanding === "undercapitalized" ||
    input.charter.warningBand === "red" ||
    (input.charter.panicTurns ?? 0) > 0;
  if (!distressed) {
    return {
      ok: false,
      reason:
        "A central bank chair may only place an undercapitalized, red-band, or panicking bank into receivership.",
    };
  }
  return { ok: true };
}

export interface SupervisoryStressScenario {
  /** Fraction of total loans written off under severe recession shock (default 0.15). */
  loanLossRate?: number;
  /** Fraction of cash-backed deposits withdrawn in a severe run (default 0.25). */
  depositRunRate?: number;
}

export interface SupervisoryStressTestResult {
  passed: boolean;
  preShockEquity: number;
  postShockEquity: number;
  loanShockLoss: number;
  runOutflow: number;
  postShockCash: number;
  postShockRequiredReserves: number;
  liquidityShortfall: number;
  postShockCapitalRatio: number;
  verdict: string;
}

/**
 * Pure supervisory stress test simulating a simultaneous loan default wave and deposit run.
 */
export function evaluateSupervisoryStressTest(
  charter: Pick<
    BankCharter,
    | "npcDeposits"
    | "playerDeposits"
    | "cashReserves"
    | "totalLoans"
    | "propBookMarkValue"
    | "sovereignTreasuryMarkValue"
    | "appliedStressLossFraction"
    | "discountWindowDebt"
    | "discountWindowArrears"
    | "cbMarginDebt"
    | "cbMarginArrears"
    | "interbankDebt"
  >,
  reserveRatio: number,
  scenario: SupervisoryStressScenario = {},
  options: BalanceSheetOptions = {}
): SupervisoryStressTestResult {
  const loanLossRate = Math.max(0, Math.min(1, scenario.loanLossRate ?? 0.15));
  const depositRunRate = Math.max(0, Math.min(1, scenario.depositRunRate ?? 0.25));

  const deposits = cashBackedDeposits(charter, options);
  const loans = Math.max(0, charter.totalLoans ?? 0);
  const liquidAssets =
    Math.max(0, charter.cashReserves ?? 0) + Math.max(0, charter.sovereignTreasuryMarkValue ?? 0);

  const preShockEquity = bankEquity(charter, options);
  const loanShockLoss = Math.round(loans * loanLossRate * 100) / 100;
  const postShockEquity = Math.round((preShockEquity - loanShockLoss) * 100) / 100;
  const remainingLoans = Math.max(0, loans - loanShockLoss);
  const postShockCapitalRatio =
    remainingLoans > 0 ? postShockEquity / remainingLoans : postShockEquity > 0 ? 1 : 0;

  const runOutflow = Math.round(deposits * depositRunRate * 100) / 100;
  const postShockCash = Math.round((liquidAssets - runOutflow) * 100) / 100;
  const remainingDeposits = Math.max(0, deposits - runOutflow);
  const postShockRequiredReserves =
    Math.round(requiredReserves({ npcDeposits: remainingDeposits }, reserveRatio) * 100) / 100;
  const liquidityShortfall = Math.max(
    0,
    Math.round((postShockRequiredReserves - postShockCash) * 100) / 100
  );

  const capitalPass = postShockEquity > 0 && postShockCapitalRatio >= MIN_CAPITAL_RATIO;
  const liquidityPass = postShockCash >= 0 && liquidityShortfall <= 0;
  const passed = capitalPass && liquidityPass;

  const verdict = passed
    ? "Survives severe loan-loss and deposit-run scenario above minimum capital and reserves."
    : !capitalPass && !liquidityPass
      ? "Fails both capital solvency and reserve liquidity under severe stress; PCA restrictions recommended."
      : !capitalPass
        ? "Fails minimum capital ratio under severe loan losses; freeze distributions and require recapitalization."
        : "Suffers reserve shortfall under a 25% deposit run; bolster liquidity or open emergency support.";

  return {
    passed,
    preShockEquity: Math.round(preShockEquity * 100) / 100,
    postShockEquity,
    loanShockLoss,
    runOutflow,
    postShockCash,
    postShockRequiredReserves,
    liquidityShortfall,
    postShockCapitalRatio,
    verdict,
  };
}
