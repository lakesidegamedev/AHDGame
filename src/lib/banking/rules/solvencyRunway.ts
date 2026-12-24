/**
 * Pure Liquidity & Capital Runway Early-Warning calculation for private banks.
 *
 * Estimates turns of liquidity and capital cushion remaining at current net
 * burn and deposit flight pressure, surfacing a `healthy` / `watch` /
 * `cure_countdown` early-warning state before a bank hits the 12-turn
 * insolvency cliff or the run-failure line.
 */

import { RUN_FAILURE_COVER_FRACTION } from "./balanceSheet";
import type { ConfidenceBand } from "./confidence";
import { INSOLVENCY_CURE_TURNS, depositFlight } from "./solvency";

export type SolvencyRunwayStatus = "healthy" | "watch" | "cure_countdown";

/** Runway threshold (in turns) at or below which a bank enters early Watch. */
export const SOLVENCY_RUNWAY_WATCH_TURNS = 24;

export interface SolvencyRunwayInput {
  cashReserves: number;
  liquidSecurities?: number;
  requiredReserves: number;
  bookEquity: number;
  npcDeposits: number;
  lastBankingIncome: number;
  warningBand?: ConfidenceBand | null;
  confidence?: number | null;
  insolventSinceTurn?: number | null;
  undercapitalizedSinceTurn?: number | null;
  currentTurn: number;
}

export interface SolvencyRunway {
  status: SolvencyRunwayStatus;
  /** Liquid cash + sellable sovereign bills above the run-failure floor. */
  liquidityBuffer: number;
  /** Estimated per-turn cash drain from negative earnings + deposit flight pressure. */
  liquidityDrainPerTurn: number;
  /** Estimated turns until hitting the run-failure floor (null when stable/growing). */
  liquidityRunwayTurns: number | null;
  /** Net book equity cushion above balance-sheet insolvency. */
  capitalBuffer: number;
  /** Per-turn equity burn when banking income is negative. */
  capitalBurnPerTurn: number;
  /** Estimated turns until book equity hits zero (null when profitable or breakeven). */
  capitalRunwayTurns: number | null;
  /** Turns remaining in the 12-turn insolvency cure window (null when solvent). */
  cureTurnsRemaining: number | null;
  /** Tightest active runway constraint (turns), or null when buffers are stable. */
  minRunwayTurns: number | null;
  /** Human-readable one-line status summary for the Banking Hub early-warning strip. */
  summary: string;
}

function safeNum(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function computeBankSolvencyRunway(input: SolvencyRunwayInput): SolvencyRunway {
  const cashReserves = Math.max(0, safeNum(input.cashReserves));
  const liquidSecurities = Math.max(0, safeNum(input.liquidSecurities));
  const requiredReserves = Math.max(0, safeNum(input.requiredReserves));
  const bookEquity = safeNum(input.bookEquity);
  const npcDeposits = Math.max(0, safeNum(input.npcDeposits));
  const lastBankingIncome = safeNum(input.lastBankingIncome);
  const currentTurn = Math.max(0, Math.trunc(safeNum(input.currentTurn)));
  const band = input.warningBand ?? "green";

  const runFloor = RUN_FAILURE_COVER_FRACTION * requiredReserves;
  const liquidityBuffer = Math.round(cashReserves + liquidSecurities - runFloor);

  const operatingBurnPerTurn = Math.max(0, -lastBankingIncome);
  const flightPerTurn = depositFlight({
    priorBand: band,
    npcDeposits,
    cashReserves,
  });
  const liquidityDrainPerTurn = Math.round(operatingBurnPerTurn + flightPerTurn);

  let liquidityRunwayTurns: number | null = null;
  if (liquidityBuffer <= 0) {
    liquidityRunwayTurns = 0;
  } else if (liquidityDrainPerTurn > 0) {
    liquidityRunwayTurns = Math.max(0, Math.floor(liquidityBuffer / liquidityDrainPerTurn));
  }

  const capitalBuffer = Math.round(bookEquity);
  const capitalBurnPerTurn = Math.round(operatingBurnPerTurn);
  let capitalRunwayTurns: number | null = null;
  if (capitalBuffer < 0) {
    capitalRunwayTurns = 0;
  } else if (capitalBurnPerTurn > 0) {
    capitalRunwayTurns = Math.max(0, Math.floor(capitalBuffer / capitalBurnPerTurn));
  }

  const hasCureStamp =
    typeof input.insolventSinceTurn === "number" && Number.isFinite(input.insolventSinceTurn);
  const cureTurnsRemaining = hasCureStamp
    ? Math.max(0, Math.trunc(input.insolventSinceTurn!) + INSOLVENCY_CURE_TURNS - currentTurn)
    : bookEquity < -0.01
      ? INSOLVENCY_CURE_TURNS
      : null;

  const activeRunways = [cureTurnsRemaining, liquidityRunwayTurns, capitalRunwayTurns].filter(
    (v): v is number => v !== null
  );
  const minRunwayTurns = activeRunways.length > 0 ? Math.min(...activeRunways) : null;

  let status: SolvencyRunwayStatus = "healthy";
  if (hasCureStamp || bookEquity < -0.01) {
    status = "cure_countdown";
  } else if (
    band === "amber" ||
    band === "red" ||
    input.undercapitalizedSinceTurn != null ||
    liquidityBuffer <= 0 ||
    (liquidityRunwayTurns !== null && liquidityRunwayTurns <= SOLVENCY_RUNWAY_WATCH_TURNS) ||
    (capitalRunwayTurns !== null && capitalRunwayTurns <= SOLVENCY_RUNWAY_WATCH_TURNS)
  ) {
    status = "watch";
  }

  let summary = "Healthy capital and liquidity buffers";
  if (status === "cure_countdown") {
    summary =
      cureTurnsRemaining !== null
        ? `Insolvency cure countdown: ${cureTurnsRemaining}t left to recapitalize`
        : "Insolvency cure active: recapitalize immediately";
  } else if (status === "watch") {
    if (liquidityRunwayTurns !== null && liquidityRunwayTurns <= SOLVENCY_RUNWAY_WATCH_TURNS) {
      summary =
        liquidityRunwayTurns === 0
          ? "Liquidity at run floor — inject vault cash"
          : `Watch: ~${liquidityRunwayTurns}t liquidity runway at current drain`;
    } else if (capitalRunwayTurns !== null && capitalRunwayTurns <= SOLVENCY_RUNWAY_WATCH_TURNS) {
      summary = `Watch: ~${capitalRunwayTurns}t capital runway at current loss rate`;
    } else if (band === "red") {
      summary = "Watch: red confidence band with elevated deposit flight";
    } else if (band === "amber") {
      summary = "Watch: amber confidence band — monitor deposit outflow";
    } else {
      summary = "Watch: capital buffer below supervisory target";
    }
  }

  return {
    status,
    liquidityBuffer,
    liquidityDrainPerTurn,
    liquidityRunwayTurns,
    capitalBuffer,
    capitalBurnPerTurn,
    capitalRunwayTurns,
    cureTurnsRemaining,
    minRunwayTurns,
    summary,
  };
}
