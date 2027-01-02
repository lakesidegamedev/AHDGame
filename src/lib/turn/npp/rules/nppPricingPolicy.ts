/**
 * How an NPP sets the same price controls a player has at each site: the
 * target against the market, the lowest price it accepts, how long it holds the
 * price on unsold stock, and how much it pays for inputs.
 *
 * Steps are deliberately small and bounded so autonomous price adjustments
 * defend margins in shortages and clear inventory in gluts without inducing
 * limit-cycle oscillation in the funded producer market. Each of the other
 * three controls turns on and off at different readings for the same reason.
 */
import type { InputBuying } from "@/lib/market/producerMarket/inputBuyingRules";

export const NPP_PRICING_POSTURE_MIN = -0.15;
export const NPP_PRICING_POSTURE_MAX = 0.15;
export const NPP_PRICING_BASE_STEP = 0.02;

/** Turns of unsold sales an NPP carries before cutting: clearing a glut, and holding out in a shortage. */
export const NPP_CLEAR_HOLD_TURNS = 0.25;
export const NPP_FIRM_HOLD_TURNS = 4;

export interface NppSectorPricingInput {
  sectorType: string;
  mothballed: boolean;
  currentPosture: number | null | undefined;
  /** Latest clearing effective posture (used as baseline when pricingPosture is unset). */
  effectivePosture?: number | null;
  /** Lowest price held, as a markup over unit cost; absent = none. */
  currentFloorMarkup?: number;
  /** Turns of unsold sales carried before cutting; absent = the market's rule. */
  currentHoldTurns?: number | null;
  currentInputBuying?: InputBuying;
  /** Fraction of offered output sold in the latest settlement (0..1), or null when unread. */
  soldShare: number | null;
  /** Peak/weighted output price ratio (>1.15 indicates shortage; <0.88 indicates glut). */
  outputShortageScore: number;
  /** Input cost pressure ratio (>1.15 indicates expensive inputs squeezing margin). */
  inputPressure: number;
  /** Sector operating profit margin (%). */
  marginPct: number;
  /** CEO competence step scale in [0.5, 1.0]. */
  pricingStepScale: number;
  /** Last run was cut because inputs did not arrive. */
  shortOfInputs?: boolean;
  /**
   * True when the subsidiary operates under the Group Supply objective and
   * this sector supplies a commodity the group consumes. Keeps pricing
   * competitive (no scarcity markups above benchmark) while preserving
   * the price floor if margins turn negative.
   */
  groupSupplyTarget?: boolean;
}

/** What the site should have from now on. */
export interface NppSectorPricingDecision {
  posture: number;
  floorMarkup: number | undefined;
  holdTurns: number | null | undefined;
  inputBuying: InputBuying | undefined;
  /** Whether the target moved; an unset target stays unset until it does. */
  postureChanged: boolean;
  changed: boolean;
}

function roundPosture(value: number): number {
  const clamped = Math.min(NPP_PRICING_POSTURE_MAX, Math.max(NPP_PRICING_POSTURE_MIN, value));
  return Math.round(clamped * 100) / 100;
}

/** Unsold stock goes at any price in a glut; a seller that sells out in a shortage holds firm. */
function nextHoldTurns(input: NppSectorPricingInput, soldShare: number): number | null | undefined {
  const now = input.currentHoldTurns;
  if (soldShare < 0.4) return NPP_CLEAR_HOLD_TURNS;
  if (
    input.groupSupplyTarget !== true &&
    soldShare >= 0.95 &&
    input.outputShortageScore >= 1.15 &&
    input.marginPct >= 0
  )
    return NPP_FIRM_HOLD_TURNS;
  if (now === NPP_CLEAR_HOLD_TURNS && soldShare >= 0.7) return undefined;
  if (now === NPP_FIRM_HOLD_TURNS && soldShare < 0.82) return undefined;
  return now;
}

/**
 * Pays up for inputs while every unit it can make sells well, and holds the
 * input bill down while dear inputs go into goods nobody buys.
 */
function nextInputBuying(input: NppSectorPricingInput, soldShare: number): InputBuying | undefined {
  const now = input.currentInputBuying;
  if (input.shortOfInputs === true && input.marginPct >= 10 && soldShare >= 0.95) return "extra";
  if (
    input.groupSupplyTarget !== true &&
    input.marginPct < -5 &&
    input.inputPressure >= 1.15 &&
    soldShare < 0.7
  )
    return "careful";
  if (now === "extra" && (input.marginPct < 5 || soldShare < 0.82)) return undefined;
  if (now === "careful" && (input.marginPct >= 3 || input.inputPressure < 1.05)) return undefined;
  return now;
}

export function decideNppSectorPricing(input: NppSectorPricingInput): NppSectorPricingDecision {
  // Start from the sector's explicit posture when set, otherwise inherit the
  // clearing engine's latest effective posture so switching to active pricing
  // never slashes an earned autoPosture shortage premium down to zero.
  const posted = [input.currentPosture, input.effectivePosture].find(
    (value): value is number => typeof value === "number" && Number.isFinite(value)
  );
  const currentPosture = roundPosture(posted ?? 0);
  const { soldShare } = input;

  if (input.mothballed || input.sectorType === "retail" || soldShare == null) {
    return {
      posture: currentPosture,
      floorMarkup: input.currentFloorMarkup,
      holdTurns: input.currentHoldTurns,
      inputBuying: input.currentInputBuying,
      postureChanged: false,
      changed: false,
    };
  }

  const scale = Number.isFinite(input.pricingStepScale)
    ? Math.min(1, Math.max(0.5, input.pricingStepScale))
    : 0.5;
  const step = Math.max(0.01, Math.round(NPP_PRICING_BASE_STEP * scale * 100) / 100);
  const held = input.currentFloorMarkup !== undefined;
  const costsEased = input.inputPressure < 1.05;

  let posture = currentPosture;
  let floorMarkup = input.currentFloorMarkup;

  if (soldShare < 0.4) {
    // Severe glut: drop the floor and step down twice as fast to clear inventory before mothballing.
    floorMarkup = undefined;
    posture = currentPosture - Math.min(0.04, Math.round(step * 2 * 100) / 100);
  } else if (soldShare < 0.7) {
    // Unsold output: drop a floor stuck above clearing and step the target down smoothly.
    floorMarkup = undefined;
    posture = currentPosture - step;
  } else if (
    (input.marginPct < 3 && input.inputPressure >= 1.15 && soldShare >= 0.8) ||
    (input.marginPct < 0 && soldShare >= 0.85)
  ) {
    // Demand holds while costs squeeze or invert margin: stop selling below cost.
    floorMarkup = 0;
    if (currentPosture < 0 || (held && input.marginPct < 0)) posture = currentPosture + step;
  } else if (input.groupSupplyTarget === true) {
    // Group Supply Focus: keep captive/group benchmark pricing competitive instead
    // of hiking scarcity premiums above market, stepping existing markups down
    // toward 0 whenever margins are healthy.
    if (costsEased && input.marginPct >= 3) floorMarkup = undefined;
    if (currentPosture > 0 && input.marginPct >= 3) posture = Math.max(0, currentPosture - step);
    else if (currentPosture < -0.01 && soldShare >= 0.85 && input.marginPct >= 5)
      posture = currentPosture + 0.01;
  } else if (soldShare >= 0.98 && input.outputShortageScore >= 1.5 && input.marginPct >= 0) {
    // Sold out into a severe shortage: capture scarcity margin faster to self-fund expansion.
    posture = currentPosture + Math.max(step, Math.round(step * 1.5 * 100) / 100);
  } else if (soldShare >= 0.95 && input.outputShortageScore >= 1.15 && input.marginPct >= 0) {
    // Sold out into a genuine shortage: capture margin smoothly up to posture cap.
    posture = currentPosture + step;
  } else if (soldShare < 0.82 && currentPosture > 0.01) {
    // Fill rate softening while priced above market: trim premium gently before glut builds.
    posture = currentPosture - 0.01;
  } else if (soldShare >= 0.85 && input.marginPct >= 5) {
    // Healthy clearing: keep earned positive premiums, but recover from prior discounts
    // and drop the floor once input pressure subsides.
    if (costsEased) floorMarkup = undefined;
    if (currentPosture < -0.01) posture = currentPosture + 0.01;
  }
  posture = roundPosture(posture);

  const holdTurns = nextHoldTurns(input, soldShare);
  const inputBuying = nextInputBuying(input, soldShare);
  const postureChanged = posture !== currentPosture;
  return {
    posture,
    floorMarkup,
    holdTurns,
    inputBuying,
    postureChanged,
    changed:
      postureChanged ||
      floorMarkup !== input.currentFloorMarkup ||
      holdTurns !== input.currentHoldTurns ||
      inputBuying !== input.currentInputBuying,
  };
}
