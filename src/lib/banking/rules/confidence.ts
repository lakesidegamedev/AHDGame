/**
 * Pure bank solvency confidence math. Provisional constants flagged for review.
 * No DB access; bankSolvencyTurn wires the inputs and writes the results.
 */
import { clampWithUpperPriority as clamp } from "@/lib/numeric/rules";
import { MIN_CAPITAL_RATIO, effectiveMinCapitalRatio } from "@/lib/banking/rules/balanceSheet";

/** Provisional - weight on reserve cover in raw confidence. */
export const CONFIDENCE_RESERVE_WEIGHT = 0.45;

/** Provisional - weight on capital cover in raw confidence. */
export const CONFIDENCE_CAPITAL_WEIGHT = 0.25;

/** Provisional - weight on asset quality in raw confidence. */
export const CONFIDENCE_ASSET_QUALITY_WEIGHT = 0.3;

/** Provisional - reserve cover is capped at this multiple of required reserves. */
export const CONFIDENCE_RESERVE_COVER_CAP = 1.5;

/** Provisional - capital cover is capped at 1. */
export const CONFIDENCE_CAPITAL_COVER_CAP = 1;

/** Provisional - arrears share of loans scales asset quality by this factor. */
export const CONFIDENCE_ARREARS_PENALTY = 0.7;

/** Provisional - defaults-last-turn share of loans scales asset quality by this factor. */
export const CONFIDENCE_DEFAULTS_PENALTY = 0.3;

/** Provisional - confidence subtracted per panic turn (capped by PANIC_TURNS_CAP). */
export const CONFIDENCE_PANIC_PENALTY_PER_TURN = 0.12;

/** Provisional - panic turns beyond this do not deepen the confidence penalty. */
export const CONFIDENCE_PANIC_TURNS_CAP = 4;

/** Provisional - flat confidence penalty when the prop book was force-liquidated this turn. */
export const CONFIDENCE_FORCED_LIQUIDATION_PENALTY = 0.15;

/** Provisional - confidence >= this is green. */
export const CONFIDENCE_BAND_GREEN_MIN = 0.7;

/** Provisional - confidence >= this (and below green) is amber; else red. */
export const CONFIDENCE_BAND_AMBER_MIN = 0.4;

export type ConfidenceBand = "green" | "amber" | "red";

export type ConfidenceInput = {
  /** The bank's ring-fenced cash (`bankCharter.cashReserves`). */
  cashReserves: number;
  /**
   * Marked sovereign treasuries the bank holds. Counted with cash as liquid
   * cover: the auto-sweep parks spare vault cash in them, and a bank can sell
   * them the same turn. Ignoring them read a bond-heavy bank as illiquid and
   * started runs on solvent banks (incident 1694, Greenbaum Group).
   */
  liquidSecurities?: number;
  /**
   * Memo of cash the shareholders put in. Not used in the score (the cash it
   * refers to is already inside `cashReserves`); kept because the callers all
   * have it and dropping the field would read as the score having changed.
   */
  postedCapital?: number;
  /**
   * CASH-BACKED deposits only (`npcDeposits`). Player savings pointed at the
   * bank are not cash the bank holds, so they cannot be in a reserve-cover
   * denominator: it goes wrong when one surface uses the whole
   * deposit aggregate and another uses this one. Read it from
   * `balanceSheet.cashBackedDeposits` rather than assembling it at the caller.
   */
  cashBackedDeposits: number;
  totalLoans: number;
  reserveRatioRequired: number;
  arrearsOutstanding: number;
  defaultsLastTurn: number;
  panicTurns: number;
  /** True when bankSolvencyTurn forced a prop-book leverage liquidation this turn. */
  forcedLiquidation?: boolean;
  /**
   * B8 discount-window stigma, already computed on the 0..1 confidence scale by
   * `discountWindowStigma`. Passed in rather than derived here so this module
   * stays pure and free of banking imports. Absent/0 for a bank that has not
   * drawn on the window, which is nearly all of them.
   */
  discountWindowStigma?: number;
  /** Legislated shift to the bank minimum capital ratio (percentage points). */
  capitalOffsetPp?: number;
};

export type ConfidenceResult = {
  confidence: number;
  band: ConfidenceBand;
};

function finiteOrZero(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export type ConfidenceCovers = {
  /** cash / required reserves, capped. */
  reserveCover: number;
  /** cash / loan book, capped at 1. */
  capitalCover: number;
  /** 1 less the arrears and defaults penalties. */
  assetQuality: number;
};

/**
 * The three cover terms, decomposed.
 *
 * Keeping the arithmetic and penalty constants in one place means a change here
 * moves the score and its explanation together. One implementation, two
 * consumers: `computeConfidence` weights them, `riskReadout` displays them.
 */
export function confidenceCovers(input: {
  cashReserves: number;
  /** Marked sovereign treasuries, counted with cash (see ConfidenceInput). */
  liquidSecurities?: number;
  cashBackedDeposits: number;
  totalLoans: number;
  reserveRatioRequired: number;
  arrearsOutstanding?: number;
  defaultsLastTurn?: number;
  capitalOffsetPp?: number;
}): ConfidenceCovers {
  const cash =
    Math.max(0, finiteOrZero(input.cashReserves)) +
    Math.max(0, finiteOrZero(input.liquidSecurities));
  const deposits = Math.max(0, finiteOrZero(input.cashBackedDeposits));
  const loans = Math.max(0, finiteOrZero(input.totalLoans));
  const ratio = Math.max(0, finiteOrZero(input.reserveRatioRequired));
  const loanDenom = Math.max(1, loans);
  const effectiveMin = effectiveMinCapitalRatio(input.capitalOffsetPp);
  const rawCapitalCover = cash / Math.max(1, loans);
  const scaledCapitalCover =
    effectiveMin === MIN_CAPITAL_RATIO
      ? rawCapitalCover
      : rawCapitalCover * (MIN_CAPITAL_RATIO / effectiveMin);

  return {
    reserveCover: Math.min(CONFIDENCE_RESERVE_COVER_CAP, cash / Math.max(1, ratio * deposits)),
    // Not `+ postedCapital`: posted capital is a memo of cash already inside
    // the reserve balance, so summing them double-counted the same money.
    capitalCover: Math.min(CONFIDENCE_CAPITAL_COVER_CAP, scaledCapitalCover),
    assetQuality: clamp(
      1 -
        clamp(Math.max(0, finiteOrZero(input.arrearsOutstanding)) / loanDenom, 0, 1) *
          CONFIDENCE_ARREARS_PENALTY -
        clamp(Math.max(0, finiteOrZero(input.defaultsLastTurn)) / loanDenom, 0, 1) *
          CONFIDENCE_DEFAULTS_PENALTY,
      0,
      1
    ),
  };
}

/**
 * Solvency/liquidity confidence in [0, 1] plus the published warning band.
 *
 *   reserveCover = cash / max(1, reserveRatio * cashBackedDeposits), capped at 1.5
 *   capitalCover = (liquid + posted) / max(1, loans), capped at 1
 *   assetQuality = 1 - arrearsShare*0.7 - defaultsShare*0.3
 *   raw = 0.45*min(1,reserveCover) + 0.25*capitalCover + 0.30*assetQuality
 *   confidence = clamp(raw - 0.12*min(panicTurns, 4) - (forcedLiq ? 0.15 : 0), 0, 1)
 */
export function computeConfidence(input: ConfidenceInput): ConfidenceResult {
  const cashReserves = Math.max(0, finiteOrZero(input.cashReserves));
  const cashBacked = Math.max(0, finiteOrZero(input.cashBackedDeposits));
  const totalLoans = Math.max(0, finiteOrZero(input.totalLoans));
  const reserveRatioRequired = Math.max(0, finiteOrZero(input.reserveRatioRequired));
  const arrearsOutstanding = Math.max(0, finiteOrZero(input.arrearsOutstanding));
  const defaultsLastTurn = Math.max(0, finiteOrZero(input.defaultsLastTurn));
  const panicTurns = Math.max(0, finiteOrZero(input.panicTurns));
  const forcedLiquidation = input.forcedLiquidation === true;

  const cover = confidenceCovers({
    cashReserves,
    liquidSecurities: input.liquidSecurities,
    cashBackedDeposits: cashBacked,
    totalLoans,
    reserveRatioRequired,
    arrearsOutstanding,
    defaultsLastTurn,
    capitalOffsetPp: input.capitalOffsetPp,
  });

  const raw =
    CONFIDENCE_RESERVE_WEIGHT * Math.min(1, cover.reserveCover) +
    CONFIDENCE_CAPITAL_WEIGHT * cover.capitalCover +
    CONFIDENCE_ASSET_QUALITY_WEIGHT * cover.assetQuality;

  // Borrowing from the lender of last resort is a signal, not just a loan: the
  // market reads it as a bank that could not fund itself elsewhere. It is a
  // penalty rather than a weight so a bank that never touches the window is
  // scored exactly as it was before B8.
  const penalized =
    raw -
    CONFIDENCE_PANIC_PENALTY_PER_TURN * Math.min(panicTurns, CONFIDENCE_PANIC_TURNS_CAP) -
    (forcedLiquidation ? CONFIDENCE_FORCED_LIQUIDATION_PENALTY : 0) -
    Math.max(0, finiteOrZero(input.discountWindowStigma));
  const confidence = clamp(penalized, 0, 1);

  const band: ConfidenceBand =
    confidence >= CONFIDENCE_BAND_GREEN_MIN
      ? "green"
      : confidence >= CONFIDENCE_BAND_AMBER_MIN
        ? "amber"
        : "red";

  return { confidence, band };
}
