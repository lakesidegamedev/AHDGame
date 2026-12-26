/**
 * Ultra-safe M4 milestone-plateau demand-scale ramp rules (pure, portable).
 *
 * Couples public procurement, conserved household spending power, fiscal scaling,
 * and residual wideEconomy tapering to installed active capacity behind four
 * independent circuit breakers and 12-turn green-streak plateau gates.
 */
import {
  COMMODITY_BASE_PRICES,
  EXTRACTABLE_RESOURCES,
  type CommodityType,
} from "@/lib/constants/commodities";
import { computeHouseholdExpectationShift } from "@/lib/budget/rules/inflationExpectations";

const EXTRACTABLE_SET: ReadonlySet<string> = new Set(EXTRACTABLE_RESOURCES);
import { fundedBookFirstChoiceFundedDemand } from "../fundedBookRules";
import { HOUSEHOLD_SPENDING_POWER_SHARE } from "../householdSpendingPowerRules";
import type { PurchaseOrder } from "../producerQuotes";

export const DEMAND_SCALE_RAMP_STAGE = {
  OFF: 0,
  MEASURE: 1,
  ACTIVE: 2,
} as const;

type DemandScaleRampStage = (typeof DEMAND_SCALE_RAMP_STAGE)[keyof typeof DEMAND_SCALE_RAMP_STAGE];

/** Default M4 milestone plateaus as fractions of national book GDP (1%, 5%, 10%, 25%, 50%). */
export const DEFAULT_DEMAND_SCALE_PLATEAUS: readonly number[] = [0.01, 0.05, 0.1, 0.25, 0.5];
/** Default hard ceiling on demandScale (50% of macro book GDP). */
export const DEFAULT_DEMAND_SCALE_MAX = 0.5;
/** Default consecutive green stability turns required at a plateau before unlocking next. */
export const DEFAULT_DEMAND_SCALE_HOLD_TURNS = 12;
/** Default household PCE share of (population * medianIncome) at demandScale = 1.0. */
const DEFAULT_DEMAND_SCALE_TARGET_PCE_SHARE = 0.58;
/** Default maximum lead over active capacity when all circuit breakers are green (+14%). */
const DEFAULT_DEMAND_SCALE_MAX_LEAD_PREMIUM = 0.14;
/** Default maximum relative upward glide of demandScale per turn (+3.5%). */
const DEFAULT_DEMAND_SCALE_MAX_RISE_PER_TURN = 0.035;
/** Default maximum relative downward glide of demandScale per turn (-1.0%). */
const DEFAULT_DEMAND_SCALE_MAX_DROP_PER_TURN = 0.01;
/** Default maximum relative severe-overheat cooling step per turn (-4.0%). */
const DEFAULT_DEMAND_SCALE_SEVERE_COOLING_PER_TURN = 0.04;
/** Gentle recovery glide cap when a starved country sits well below installed capacity under calm prices. */
const CAPACITY_UNDERUTILIZED_RECOVERY_SHARE = 0.8;
const CAPACITY_UNDERUTILIZED_MAX_RISE = 0.02;
/** Deeply starved recovery: lets economies stuck far below capacity with >=85% fill and slack labor recover past extraction ceilings. */
const CAPACITY_DEEP_STARVED_RECOVERY_SHARE = 0.25;
const CAPACITY_DEEP_STARVED_FAST_SHARE = 0.1;
const CAPACITY_DEEP_STARVED_MAX_RISE = 0.05;
const CAPACITY_CALM_CATCHUP_MAX_RISE = 0.12;
const CAPACITY_CALM_CATCHUP_MIN_CAP_SHARE = 0.05;
const CAPACITY_DEEP_STARVED_MIN_FILL = 0.85;
/** Sub-tripwire brakeHeat tolerance for plateau green turns and calm catch-up (tripwire fires at 0.50). */
const PLATEAU_GREEN_MAX_BRAKE_HEAT = 0.15;
/** Default glide blend toward active plateau ceiling when brakes are green (0 = strictly capacity-tethered). */
const DEFAULT_DEMAND_SCALE_GLIDE_SHARE = 0;
/** Slow EMA smoothing factor for rolling price and shortage baselines (half-life ~5.5 turns). */
const RAMP_BASELINE_EMA_ALPHA = 0.12;
/** Floor preventing startup wobbles from zeroing an active country's scale. */
const DEMAND_SCALE_MIN_ACTIVE_FLOOR = 0.0004;
/** Conservative glide multiplier for countries without complete regional labor ledgers (capped at plateau 0). */
const INCOMPLETE_LABOR_GLIDE_MULTIPLIER = 0.35;

export interface DemandScaleRampEnvInput {
  demandScaleRampStage?: number;
  demandScaleRampPaused?: boolean;
  demandScaleRampMax?: number;
  demandScaleRampHoldTurns?: number;
  demandScaleRampPlateaus?: readonly number[];
  demandScaleRampConserveM2?: boolean;
  demandScaleRampMaxRise?: number;
  demandScaleRampMaxLead?: number;
  demandScaleRampGlideShare?: number;
  householdSpendingPowerShare?: number;
}

export interface DemandScaleRampConfig {
  stage: DemandScaleRampStage;
  /** Soft freeze kill switch: halts upward ramp & plateau unlocks while allowing cooling. */
  paused: boolean;
  /** Hard upper ceiling on demandScale in [0.001, 1.0]. */
  maxDemandScale: number;
  /** Ordered ascending milestone plateaus in (0, maxDemandScale]. */
  milestonePlateaus: readonly number[];
  /** Consecutive green turns required before unlocking the next milestone plateau. */
  plateauHoldTurns: number;
  /** When true, household spending-power top-ups transfer from externalBroadMoney (delta M2 = 0). */
  conserveM2: boolean;
  /** Target PCE share of (pop * medianIncome) at demandScale = 1.0. */
  targetHouseholdPceShare: number;
  initialHouseholdSpendingPowerShare: number;
  /** Maximum lead above activeCapacityGdpShare for capacityTarget (superseded by glideShare while below tripwire heat). */
  maxLeadPremium: number;
  /** Largest upward relative step per turn. */
  maxRisePerTurn: number;
  /** Largest downward relative step per turn. */
  maxDropPerTurn: number;
  /** Largest downward relative step per turn under severe price overheat. */
  severeCoolingPerTurn: number;
  /** Blend [0..1] from capacityTarget toward activeCeiling (tapers smoothly to 0 by brakeHeat >= 0.5 or pause). */
  glideShare: number;
}

export interface DemandScaleRampCountryState {
  /** Persisted glided demandScale in (0, maxDemandScale]. */
  demandScale: number;
  /** 0-based index into milestonePlateaus currently unlocked. */
  plateauIndex: number;
  /** Consecutive turns all stability gates passed while near the active plateau. */
  greenStreakAtPlateau: number;
  /** Last turn this state was evaluated (for replay idempotency). */
  turn: number;
  /** Rolling EMA baseline of median commodity price / base ratio (avoids legacy-price lock). */
  medianPriceEma?: number;
  /** Rolling EMA baseline of 90th-percentile commodity price / base ratio. */
  p90PriceEma?: number;
  /** Rolling EMA baseline of highest single-commodity price / base ratio. */
  maxPriceEma?: number;
  /** Rolling EMA baseline of shortageGoodShare (avoids pre-existing legacy shortage lock). */
  shortageShareEma?: number;
}

export interface DemandScaleRampTelemetry {
  /** Active installed capacity value-added per turn / book GDP per turn (0..1). */
  activeCapacityGdpShare: number;
  /** Mean commodity price / base ratio (1.0 = neutral). */
  avgPriceRatio: number;
  /** Median commodity price / base ratio (robust to legacy outlier sectors; fallback: avgPriceRatio). */
  medianPriceRatio?: number;
  /** 90th-percentile (3rd-highest) commodity price / base ratio (robust to 1 outlier like ordnance). */
  p90PriceRatio: number;
  /** Highest single-commodity price / base ratio. */
  maxPriceRatio: number;
  /** Fraction of traded commodities with demand > 1.10 * supply (0..1). */
  shortageGoodShare: number;
  /** Value-weighted fulfilled demand over requested demand (0..1). */
  marketFillRate: number;
  /** Fraction of operating sectors with positive profit (0..1). */
  profitableSectorShare: number;
  /** Household wallet cash / per-turn household inflow (turns). */
  householdWalletTurns: number;
  /** Desired corporate jobs divided by employed corporate workers plus jobseekers. */
  laborTightness: number | null;
  /** Share of populated regions with a current labor ledger. */
  laborCoverage?: number;
  /** Mean extraction deposit ceiling factor across extraction sectors (1.0 = unbound). */
  extractionCeilingFactor: number;
  /** Demand-weighted fill rate across extractable commodities in `[0, 1]`; absent when unmeasured. */
  extractableFillRate?: number;
  /** Lowest per-commodity fill rate across active extractables in `[0, 1]`; absent when unmeasured. */
  worstExtractableFillRate?: number;
  /** Optional consumer expected annual CPI (%) when expectations coupling is active. */
  expectedInflationPct?: number;
  /** Optional policy prime rate (%) for evaluating active central-bank easing during deflation. */
  primeRatePct?: number;
  /** Optional neutral prime rate (%) paired with `primeRatePct`. */
  neutralPrimeRatePct?: number;
  /** Optional inflation target (%) paired with `expectedInflationPct`. */
  targetInflationPct?: number;
}

export type DemandScaleRampTripwire =
  | "operator_paused"
  | "physical_supply_wall"
  | "tail_price_spike"
  | "avg_price_heat"
  | "shortage_breadth"
  | "sector_solvency"
  | "wallet_overhang";

export interface DemandScaleRampDecision {
  nextState: DemandScaleRampCountryState;
  /** Unified country demand scale applied across publicBuyer, transfers, fiscalScale & HH power. */
  demandScale: number;
  /** Household spending-power share of (pop * medianIncome) for this country. */
  householdSpendingPowerShare: number;
  /** Scaling factor for residual wideEconomy orders (`max(0, 1 - demandScale)`). */
  residualWideEconomyFactor: number;
  /** Effective lead multiplier applied over activeCapacityGdpShare. */
  leadMultiplier: number;
  /** Currently unlocked plateau ceiling (or maxDemandScale). */
  activeCeiling: number;
  /** Combined circuit-breaker heat in [0, 1]. */
  brakeHeat: number;
  /** Severe overheat cooling signal in [0, 1]. */
  severeOverheat: number;
  /** Relative drift of median commodity price vs rolling EMA baseline. */
  medianPriceDrift: number;
  /** Relative drift of p90 commodity price vs rolling EMA baseline. */
  p90PriceDrift: number;
  /** Highest-priority tripwire currently active, or null when all clear. */
  tripwireReason: DemandScaleRampTripwire | null;
}

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);
const finiteOr = (x: unknown, fallback: number): number =>
  typeof x === "number" && Number.isFinite(x) ? x : fallback;

function normalizeDemandScaleRampStage(raw: unknown): DemandScaleRampStage {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEMAND_SCALE_RAMP_STAGE.OFF;
  const n = Math.trunc(raw);
  if (n >= DEMAND_SCALE_RAMP_STAGE.ACTIVE) return DEMAND_SCALE_RAMP_STAGE.ACTIVE;
  if (n >= DEMAND_SCALE_RAMP_STAGE.MEASURE) return DEMAND_SCALE_RAMP_STAGE.MEASURE;
  return DEMAND_SCALE_RAMP_STAGE.OFF;
}

export function demandScaleRampMeasureOn(env: DemandScaleRampEnvInput): boolean {
  return normalizeDemandScaleRampStage(env.demandScaleRampStage) >= DEMAND_SCALE_RAMP_STAGE.MEASURE;
}

export function demandScaleRampActive(env: DemandScaleRampEnvInput): boolean {
  return normalizeDemandScaleRampStage(env.demandScaleRampStage) >= DEMAND_SCALE_RAMP_STAGE.ACTIVE;
}

export function normalizeDemandScaleRampConfig(
  env: DemandScaleRampEnvInput
): DemandScaleRampConfig {
  const stage = normalizeDemandScaleRampStage(env.demandScaleRampStage);
  const maxDemandScale = clamp(
    finiteOr(env.demandScaleRampMax, DEFAULT_DEMAND_SCALE_MAX),
    0.001,
    1.0
  );
  const rawPlateaus =
    Array.isArray(env.demandScaleRampPlateaus) && env.demandScaleRampPlateaus.length > 0
      ? env.demandScaleRampPlateaus
      : DEFAULT_DEMAND_SCALE_PLATEAUS;
  const filtered = [
    ...new Set(
      rawPlateaus
        .filter((p) => typeof p === "number" && Number.isFinite(p) && p > 0)
        .map((p) => Math.min(maxDemandScale, p))
    ),
  ].sort((a, b) => a - b);
  const milestonePlateaus = filtered.length > 0 ? filtered : [maxDemandScale];
  const plateauHoldTurns = Math.max(
    1,
    Math.trunc(finiteOr(env.demandScaleRampHoldTurns, DEFAULT_DEMAND_SCALE_HOLD_TURNS))
  );
  return {
    stage,
    paused: env.demandScaleRampPaused === true,
    maxDemandScale,
    milestonePlateaus,
    plateauHoldTurns,
    conserveM2: env.demandScaleRampConserveM2 !== false,
    targetHouseholdPceShare: DEFAULT_DEMAND_SCALE_TARGET_PCE_SHARE,
    initialHouseholdSpendingPowerShare: clamp(
      finiteOr(env.householdSpendingPowerShare, HOUSEHOLD_SPENDING_POWER_SHARE),
      Number.EPSILON,
      1
    ),
    maxLeadPremium: clamp(
      finiteOr(env.demandScaleRampMaxLead, DEFAULT_DEMAND_SCALE_MAX_LEAD_PREMIUM),
      0,
      1.0
    ),
    maxRisePerTurn: clamp(
      finiteOr(env.demandScaleRampMaxRise, DEFAULT_DEMAND_SCALE_MAX_RISE_PER_TURN),
      0.005,
      0.25
    ),
    maxDropPerTurn: DEFAULT_DEMAND_SCALE_MAX_DROP_PER_TURN,
    severeCoolingPerTurn: DEFAULT_DEMAND_SCALE_SEVERE_COOLING_PER_TURN,
    glideShare: clamp01(finiteOr(env.demandScaleRampGlideShare, DEFAULT_DEMAND_SCALE_GLIDE_SHARE)),
  };
}

/**
 * Advances one country's M4 milestone-plateau demand scale by one turn.
 *
 * Replay-safe: if `prev.turn === turn`, returns the prior scale without double-stepping.
 */
export function stepDemandScaleRamp(
  prev: DemandScaleRampCountryState | null | undefined,
  telemetry: DemandScaleRampTelemetry,
  config: DemandScaleRampConfig,
  turn: number
): DemandScaleRampDecision {
  const maxCap = clamp(config.maxDemandScale, 0.001, 1.0);
  const plateaus = config.milestonePlateaus.filter((p) => Number.isFinite(p) && p > 0);
  const hasPlateaus = plateaus.length > 0;
  let plateauIndex = hasPlateaus
    ? clamp(Math.trunc(prev?.plateauIndex ?? 0), 0, plateaus.length - 1)
    : 0;
  const activeCeiling = hasPlateaus ? Math.min(maxCap, plateaus[plateauIndex]!) : maxCap;

  const avgPrice = finiteOr(telemetry.avgPriceRatio, 1);
  const medianPrice = finiteOr(telemetry.medianPriceRatio, avgPrice);
  const p90Price = finiteOr(telemetry.p90PriceRatio, avgPrice);
  const maxPrice = finiteOr(telemetry.maxPriceRatio, p90Price);
  const shortageShare = clamp01(finiteOr(telemetry.shortageGoodShare, 0));
  const fillRate = clamp01(finiteOr(telemetry.marketFillRate, 1));
  const profitableShare = clamp01(finiteOr(telemetry.profitableSectorShare, 1));
  const walletTurns = Math.max(0, finiteOr(telemetry.householdWalletTurns, 1));
  const laborTightness = Math.max(0, finiteOr(telemetry.laborTightness, 0));
  const laborCoverageComplete =
    Number.isFinite(telemetry.laborTightness) && (telemetry.laborCoverage ?? 1) === 1;
  const extractionFactor = clamp01(finiteOr(telemetry.extractionCeilingFactor, 1));
  const capShare = clamp01(finiteOr(telemetry.activeCapacityGdpShare, 0));

  const prevMedianEma =
    typeof prev?.medianPriceEma === "number" &&
    Number.isFinite(prev.medianPriceEma) &&
    prev.medianPriceEma > 0
      ? prev.medianPriceEma
      : medianPrice;
  const prevP90Ema =
    typeof prev?.p90PriceEma === "number" &&
    Number.isFinite(prev.p90PriceEma) &&
    prev.p90PriceEma > 0
      ? prev.p90PriceEma
      : p90Price;
  const prevMaxEma =
    typeof prev?.maxPriceEma === "number" &&
    Number.isFinite(prev.maxPriceEma) &&
    prev.maxPriceEma > 0
      ? prev.maxPriceEma
      : maxPrice;
  const prevShortageEma =
    typeof prev?.shortageShareEma === "number" && Number.isFinite(prev.shortageShareEma)
      ? clamp01(prev.shortageShareEma)
      : shortageShare;

  const medianPriceDrift = prevMedianEma > 0 ? medianPrice / prevMedianEma - 1 : 0;
  const p90PriceDrift = prevP90Ema > 0 ? p90Price / prevP90Ema - 1 : 0;
  const maxPriceDrift = prevMaxEma > 0 ? maxPrice / prevMaxEma - 1 : 0;

  // 4 independent circuit-breaker tripwires (momentum-based so flat/cooling legacy prices never lock).
  const avgPriceHeat = clamp01((medianPriceDrift - 0.03) / 0.07);
  const broadDisinflation = medianPriceDrift <= 0;
  const tailPriceHeat = Math.max(
    broadDisinflation
      ? clamp01((p90PriceDrift - 0.15) / 0.15)
      : clamp01((p90PriceDrift - 0.05) / 0.1),
    maxPrice > 2.2 ? clamp01((maxPriceDrift - (broadDisinflation ? 0.3 : 0.2)) / 0.25) : 0
  );
  const shortageBaseline = broadDisinflation
    ? Math.max(0.35, prevShortageEma + 0.12)
    : Math.max(0.25, prevShortageEma + 0.08);
  const fillShortageHeat = broadDisinflation
    ? clamp01((0.7 - fillRate) / 0.2)
    : clamp01((0.85 - fillRate) / 0.15);
  const shortageHeat = Math.max(
    clamp01((shortageShare - shortageBaseline) / 0.2),
    fillShortageHeat
  );
  const laborWallHeat = clamp01((laborTightness - 0.88) / 0.12);
  const rawExtWallHeat = clamp01((0.82 - extractionFactor) / 0.12);
  const hasExtFill =
    typeof telemetry.extractableFillRate === "number" &&
    Number.isFinite(telemetry.extractableFillRate);
  const extFill = hasExtFill ? clamp01(telemetry.extractableFillRate!) : null;
  const worstExtFill =
    typeof telemetry.worstExtractableFillRate === "number" &&
    Number.isFinite(telemetry.worstExtractableFillRate)
      ? clamp01(telemetry.worstExtractableFillRate)
      : extFill;
  // Deposit-capped mining equipment only constitutes a physical supply wall when
  // raw extractable orders are actually going unfilled, not during a surplus.
  const extScarcityGate =
    extFill != null && worstExtFill != null
      ? clamp01(Math.max((0.98 - extFill) / 0.08, (0.95 - worstExtFill) / 0.12))
      : 1;
  const extWallHeat = rawExtWallHeat * extScarcityGate;
  const supplyWallHeat = Math.max(laborWallHeat, extWallHeat);
  // Never cut demand for low sector solvency during deflation/oversupply (worsens the glut).
  const solvencyHeat = medianPriceDrift > 0 ? clamp01((0.7 - profitableShare) / 0.25) : 0;
  const walletHeat = clamp01((walletTurns - 2.7) / 0.8);

  const brakeHeat = Math.max(
    avgPriceHeat,
    tailPriceHeat,
    shortageHeat,
    supplyWallHeat,
    solvencyHeat,
    walletHeat
  );
  // Physical supply walls hold expansion via brakeHeat instead of compounding forced contraction;
  // only genuine price spikes trigger active demand cooling (capped at severeCoolingPerTurn = -4%/turn).
  const severeOverheat = Math.max(
    clamp01((medianPriceDrift - 0.12) / 0.08),
    broadDisinflation
      ? clamp01((p90PriceDrift - 0.25) / 0.15)
      : clamp01((p90PriceDrift - 0.18) / 0.12),
    maxPrice > 2.8 ? clamp01((maxPriceDrift - 0.45) / 0.3) : 0
  );

  // Small epsilon avoids IEEE-754 boundary misses on exact decimal tripwires (e.g. (3.1 - 2.7) / 0.8).
  const tripwireHeatThreshold = 0.5 - 1e-12;
  let tripwireReason: DemandScaleRampTripwire | null = null;
  if (supplyWallHeat >= tripwireHeatThreshold) tripwireReason = "physical_supply_wall";
  else if (tailPriceHeat >= tripwireHeatThreshold) tripwireReason = "tail_price_spike";
  else if (avgPriceHeat >= tripwireHeatThreshold) tripwireReason = "avg_price_heat";
  else if (shortageHeat >= tripwireHeatThreshold) tripwireReason = "shortage_breadth";
  else if (solvencyHeat >= tripwireHeatThreshold) tripwireReason = "sector_solvency";
  else if (walletHeat >= tripwireHeatThreshold) tripwireReason = "wallet_overhang";
  else if (config.paused) tripwireReason = "operator_paused";

  const expectedInfl =
    typeof telemetry.expectedInflationPct === "number" &&
    Number.isFinite(telemetry.expectedInflationPct)
      ? telemetry.expectedInflationPct
      : null;
  const neutralRate =
    typeof telemetry.neutralPrimeRatePct === "number" &&
    Number.isFinite(telemetry.neutralPrimeRatePct)
      ? telemetry.neutralPrimeRatePct
      : 3.0;
  const policyPrime =
    typeof telemetry.primeRatePct === "number" && Number.isFinite(telemetry.primeRatePct)
      ? telemetry.primeRatePct
      : neutralRate;
  const targetInfl =
    typeof telemetry.targetInflationPct === "number" &&
    Number.isFinite(telemetry.targetInflationPct)
      ? telemetry.targetInflationPct
      : 2.0;
  const expShift =
    expectedInfl != null
      ? computeHouseholdExpectationShift({
          expectedInflation: expectedInfl,
          targetInflation: targetInfl,
          primeRate: policyPrime,
          neutralPrimeRate: neutralRate,
        })
      : null;
  const m4HouseholdPceMultiplier = expShift ? expShift.m4PceMultiplier : 1;

  // Same-turn replay: keep exact state, scale, and EMAs without double-stepping.
  if (prev && prev.turn === turn && Number.isFinite(prev.demandScale) && prev.demandScale > 0) {
    const frozenScale = clamp(prev.demandScale, 0, activeCeiling);
    return {
      nextState: { ...prev, demandScale: frozenScale },
      demandScale: frozenScale,
      householdSpendingPowerShare: clamp(
        frozenScale * config.targetHouseholdPceShare * m4HouseholdPceMultiplier,
        0,
        1
      ),
      residualWideEconomyFactor: Math.max(0, 1 - frozenScale),
      leadMultiplier: 1,
      activeCeiling,
      brakeHeat,
      severeOverheat,
      medianPriceDrift,
      p90PriceDrift,
      tripwireReason,
    };
  }

  const startupScale = Math.min(
    activeCeiling,
    config.initialHouseholdSpendingPowerShare / config.targetHouseholdPceShare
  );
  const floor = Math.min(DEMAND_SCALE_MIN_ACTIVE_FLOOR, startupScale);
  const hasPriorScale = prev != null && Number.isFinite(prev.demandScale) && prev.demandScale > 0;
  const prevScale = hasPriorScale ? clamp(prev.demandScale, 0, maxCap) : startupScale;

  // Lead-car pull tapers smoothly to 1.00 near the active plateau ceiling; soft pause zeroes lead.
  const ceilingHeadroom =
    activeCeiling > 0 ? clamp01((activeCeiling - capShare) / (activeCeiling * 0.25)) : 0;
  const effectiveMaxLead = config.paused ? 1.0 : 1 + config.maxLeadPremium * ceilingHeadroom;
  const leadMultiplier =
    effectiveMaxLead * (1 - brakeHeat) + 1.0 * brakeHeat - 0.06 * severeOverheat;

  const capacityTarget = clamp(capShare * leadMultiplier, floor, activeCeiling);
  // Countries with incomplete regional labor ledgers still get a conservative bounded glide
  // capped at the first milestone plateau; full labor coverage is required above plateau 0.
  const firstPlateauCeiling = hasPlateaus ? Math.min(maxCap, plateaus[0]!) : maxCap;
  const glideCeiling = laborCoverageComplete
    ? activeCeiling
    : Math.min(activeCeiling, firstPlateauCeiling);
  const laborGlideMultiplier = laborCoverageComplete ? 1 : INCOMPLETE_LABOR_GLIDE_MULTIPLIER;
  // Taper glide smoothly below the 0.5 tripwire line and snap to 0 at >= 0.5.
  const effectiveGlideShare = config.glideShare * laborGlideMultiplier * clamp01(1 - brakeHeat * 2);
  const rawTarget =
    !config.paused && effectiveGlideShare > 0 && glideCeiling > capacityTarget
      ? clamp(
          capacityTarget + (glideCeiling - capacityTarget) * effectiveGlideShare,
          floor,
          glideCeiling
        )
      : capacityTarget;
  // Hold-on-caution hysteresis only protects against brake-induced target collapse relative to
  // the unbraked target:
  // - Calm capacity losses (calmTarget < prevScale) step down smoothly toward target (up to -1%/turn).
  // - Caution-only brakes (brakeHeat > 0, severeOverheat = 0) hold at min(prevScale, calmTarget)
  //   and taper upward steps to 0 by brakeHeat >= 0.5.
  // - Severe overheat lowers both the caution floor and maxUp proportionally (up to -4%/turn),
  //   guaranteeing cooling below prevScale even when installed capacity keeps rawTarget above prevScale.
  const calmCapacityTarget = clamp(capShare * effectiveMaxLead, floor, activeCeiling);
  const calmGlideShare = config.glideShare * laborGlideMultiplier;
  const calmTarget =
    !config.paused && calmGlideShare > 0 && glideCeiling > calmCapacityTarget
      ? clamp(
          calmCapacityTarget + (glideCeiling - calmCapacityTarget) * calmGlideShare,
          floor,
          glideCeiling
        )
      : calmCapacityTarget;
  const severeCoolingScale = Math.max(
    floor,
    prevScale * (1 - config.severeCoolingPerTurn * severeOverheat)
  );
  const cautionFloor =
    !config.paused && brakeHeat > 0
      ? Math.min(prevScale, calmTarget) * (1 - config.severeCoolingPerTurn * severeOverheat)
      : 0;
  const effectiveTarget = Math.max(rawTarget, cautionFloor);
  const priceOrWalletHeat = Math.max(avgPriceHeat, tailPriceHeat, solvencyHeat, walletHeat);
  const underutilizedCapacityCeiling = Math.min(
    activeCeiling,
    capShare * CAPACITY_UNDERUTILIZED_RECOVERY_SHARE
  );
  // A binding labor or extraction wall holds the economy at capacity; ordinary recovery must not
  // push into it. When an economy sits deeply starved below installed capacity with slack labor,
  // healthy >=85% market fills, and calm prices, allow bounded catch-up recovery past extraction
  // deposit ceilings so consumer demand does not freeze near zero indefinitely.
  const allowUnderutilizedRecovery =
    !config.paused &&
    severeOverheat === 0 &&
    priceOrWalletHeat < tripwireHeatThreshold &&
    shortageHeat < tripwireHeatThreshold &&
    supplyWallHeat < tripwireHeatThreshold &&
    medianPriceDrift <= 0.03 &&
    prevScale < underutilizedCapacityCeiling;
  const hasObservedFill =
    typeof telemetry.marketFillRate === "number" && Number.isFinite(telemetry.marketFillRate);
  const deepStarvedCeiling = Math.min(
    activeCeiling,
    capShare * CAPACITY_DEEP_STARVED_RECOVERY_SHARE
  );
  const deepStarvedFastCeiling = Math.min(
    activeCeiling,
    capShare * CAPACITY_DEEP_STARVED_FAST_SHARE
  );
  // Deep-starved recovery requires measured market fill and a complete labor ledger: missing
  // telemetry defaults to optimistic calm values and must not unlock catch-up past supply walls.
  const allowDeepStarvedRecovery =
    !config.paused &&
    severeOverheat === 0 &&
    priceOrWalletHeat < tripwireHeatThreshold &&
    shortageHeat < tripwireHeatThreshold &&
    laborWallHeat < tripwireHeatThreshold &&
    laborCoverageComplete &&
    hasObservedFill &&
    fillRate >= CAPACITY_DEEP_STARVED_MIN_FILL &&
    medianPriceDrift <= 0.03 &&
    prevScale < deepStarvedCeiling;
  const standardMaxUp = prevScale * (1 + config.maxRisePerTurn * clamp01(1 - brakeHeat * 2));
  const recoveryMaxUp = Math.min(
    underutilizedCapacityCeiling,
    prevScale * (1 + Math.min(config.maxRisePerTurn, CAPACITY_UNDERUTILIZED_MAX_RISE))
  );
  // Thresholds are shares of installed capacity (10% fast band, 25% slow band), each bounded by
  // the current plateau ceiling so the ramp never overshoots activeCeiling.
  const deepStarvedTaper =
    prevScale <= deepStarvedFastCeiling || deepStarvedCeiling <= deepStarvedFastCeiling
      ? 1
      : clamp01((deepStarvedCeiling - prevScale) / (deepStarvedCeiling - deepStarvedFastCeiling));
  const deepStarvedRise = Math.min(
    config.maxRisePerTurn,
    CAPACITY_UNDERUTILIZED_MAX_RISE +
      (CAPACITY_DEEP_STARVED_MAX_RISE - CAPACITY_UNDERUTILIZED_MAX_RISE) * deepStarvedTaper
  );
  const deepStarvedMaxUp = Math.min(deepStarvedCeiling, prevScale * (1 + deepStarvedRise));
  // Calm mature economies far below installed corporate capacity catch up faster than the
  // default global glide cap without accelerating fresh-world startups or overheating economies.
  const allowCalmCapacityCatchUp =
    allowDeepStarvedRecovery &&
    brakeHeat <= PLATEAU_GREEN_MAX_BRAKE_HEAT &&
    capShare >= CAPACITY_CALM_CATCHUP_MIN_CAP_SHARE;
  const calmCatchUpFloorRise = Math.max(config.maxRisePerTurn, CAPACITY_DEEP_STARVED_MAX_RISE);
  const calmCatchUpRise =
    calmCatchUpFloorRise +
    Math.max(0, CAPACITY_CALM_CATCHUP_MAX_RISE - calmCatchUpFloorRise) * deepStarvedTaper;
  const calmCatchUpMaxUp = Math.min(deepStarvedCeiling, prevScale * (1 + calmCatchUpRise));
  const maxUp =
    severeOverheat > 0
      ? Math.min(prevScale, severeCoolingScale)
      : config.paused
        ? prevScale
        : allowCalmCapacityCatchUp
          ? Math.max(standardMaxUp, calmCatchUpMaxUp)
          : allowDeepStarvedRecovery
            ? Math.max(standardMaxUp, deepStarvedMaxUp)
            : allowUnderutilizedRecovery
              ? Math.max(standardMaxUp, recoveryMaxUp)
              : standardMaxUp;
  // Severe overheat may cool faster than the calm capacity-glide step; otherwise the lower bound
  // would clamp the cooling step back to maxDropPerTurn.
  const minDown =
    prevScale * (1 - Math.max(config.maxDropPerTurn, config.severeCoolingPerTurn * severeOverheat));
  const nextScale = hasPriorScale
    ? clamp(effectiveTarget, Math.min(minDown, activeCeiling), Math.min(maxUp, activeCeiling))
    : startupScale;

  // Milestone plateau verification gate (strictly consecutive turns, frozen when paused, braking, or in deflation expectations).
  // Passive central banks stay frozen below -0.5% expected CPI; active easing releases mild deflation (-0.5%..-1.5%),
  // while deep entrenched deflation (<-1.5%) still freezes unlocks.
  const freezePlateauForDeflation =
    expectedInfl != null && (expectedInfl < -1.5 || (expShift?.m4PausePlateauUnlock ?? false));
  const isConsecutiveTurn = prev != null && prev.turn === turn - 1;
  let greenStreak = isConsecutiveTurn ? Math.max(0, Math.trunc(prev.greenStreakAtPlateau ?? 0)) : 0;
  if (config.paused || freezePlateauForDeflation) {
    greenStreak = 0;
  } else if (hasPlateaus && plateauIndex < plateaus.length - 1) {
    const nearPlateau = capShare >= activeCeiling * 0.82 || nextScale >= activeCeiling * 0.95;
    const nonHeatGatesGreen =
      medianPriceDrift <= 0.04 &&
      (p90PriceDrift <= 0.08 || (broadDisinflation && p90PriceDrift <= 0.15)) &&
      (maxPrice <= 2.8 || maxPriceDrift <= 0.15) &&
      fillRate >= 0.85 &&
      profitableShare >= 0.75 &&
      walletTurns <= 2.7 &&
      laborCoverageComplete &&
      laborTightness <= 0.92;
    // Allow minor sub-0.15 trace brakeHeat so a single resource dipping just under 95% fill
    // cannot stall plateau unlocks indefinitely; tripwire heat (>= 0.50) still resets to zero.
    const allGatesGreen = brakeHeat <= PLATEAU_GREEN_MAX_BRAKE_HEAT && nonHeatGatesGreen;

    if (nearPlateau && allGatesGreen) {
      greenStreak += 1;
      if (greenStreak >= config.plateauHoldTurns) {
        plateauIndex += 1;
        greenStreak = 0;
      }
    } else if (nearPlateau && nonHeatGatesGreen && brakeHeat < tripwireHeatThreshold) {
      greenStreak = Math.max(0, greenStreak - 1);
    } else {
      greenStreak = 0;
    }
  } else {
    greenStreak = 0;
  }

  const nextMedianPriceEma =
    prevMedianEma + RAMP_BASELINE_EMA_ALPHA * (medianPrice - prevMedianEma);
  const nextP90PriceEma = prevP90Ema + RAMP_BASELINE_EMA_ALPHA * (p90Price - prevP90Ema);
  const nextMaxPriceEma = prevMaxEma + RAMP_BASELINE_EMA_ALPHA * (maxPrice - prevMaxEma);
  const nextShortageShareEma =
    prevShortageEma + RAMP_BASELINE_EMA_ALPHA * (shortageShare - prevShortageEma);

  return {
    nextState: {
      demandScale: nextScale,
      plateauIndex,
      greenStreakAtPlateau: greenStreak,
      turn,
      medianPriceEma: nextMedianPriceEma,
      p90PriceEma: nextP90PriceEma,
      maxPriceEma: nextMaxPriceEma,
      shortageShareEma: nextShortageShareEma,
    },
    demandScale: nextScale,
    householdSpendingPowerShare: clamp(
      nextScale * config.targetHouseholdPceShare * m4HouseholdPceMultiplier,
      0,
      config.targetHouseholdPceShare
    ),
    residualWideEconomyFactor: Math.max(0, 1 - nextScale),
    leadMultiplier,
    activeCeiling,
    brakeHeat,
    severeOverheat,
    medianPriceDrift,
    p90PriceDrift,
    tripwireReason,
  };
}

interface CountryBookSample {
  countryId: string;
  commodity: string;
  supply: number;
  demand: number;
  requested?: number;
  funded?: number;
  spilloverRequested?: number;
  filled?: number;
}

export interface CountryTelemetryInputs {
  countryId: string;
  activeCapacityVaAnchor: number;
  bookGdpPerTurnAnchor: number;
  /** Commodity price / base ratios observed for this country (fallback: global price ratios). */
  priceRatios: readonly number[];
  /** Previous turn's funded country book rows for this country (optional). */
  priorBookRows?: readonly CountryBookSample[];
  /** Optional unit price overrides by commodity for value-weighted demand fill rate. */
  unitPriceByCommodity?: ReadonlyMap<string, number>;
  /** Active operating sectors' prior profit & extraction utilization readings. */
  sectors?: readonly {
    profit?: number | null;
    extractionUtilization?: number | null;
    /** Pre-haircut active capacity value weight (defaults to 1 when omitted). */
    extractionWeight?: number | null;
  }[];
  laborTightness?: number | null;
  laborCoverage?: number;
  /** Total opening household wallet cash (anchor) across states in this country. */
  householdWalletCashAnchor?: number;
  /** Total per-turn household income (wages + transfers + float, anchor) in this country. */
  householdTurnIncomeAnchor?: number;
}

/** Derives per-country circuit-breaker telemetry from live turn inputs. */
export function buildCountryRampTelemetry(input: CountryTelemetryInputs): DemandScaleRampTelemetry {
  const gdp = finiteOr(input.bookGdpPerTurnAnchor, 0);
  const va = Math.max(0, finiteOr(input.activeCapacityVaAnchor, 0));
  const activeCapacityGdpShare = gdp > 0 ? clamp01(va / gdp) : 0;

  const validPrices = input.priceRatios
    .filter((r) => typeof r === "number" && Number.isFinite(r) && r > 0)
    .sort((a, b) => b - a);
  const avgPriceRatio =
    validPrices.length > 0 ? validPrices.reduce((s, r) => s + r, 0) / validPrices.length : 1;
  const medianPriceRatio =
    validPrices.length === 0
      ? 1
      : validPrices.length % 2 === 1
        ? validPrices[(validPrices.length - 1) / 2]!
        : (validPrices[validPrices.length / 2 - 1]! + validPrices[validPrices.length / 2]!) / 2;
  const maxPriceRatio = validPrices[0] ?? 1;
  const p90Idx = Math.min(
    Math.max(0, validPrices.length - 1),
    Math.max(0, Math.floor(validPrices.length * 0.1))
  );
  const p90PriceRatio = validPrices[p90Idx] ?? maxPriceRatio;

  let shortCount = 0;
  let activeGoods = 0;
  let demandValueSum = 0;
  let filledValueSum = 0;
  let extDemandValueSum = 0;
  let extFilledValueSum = 0;
  let worstExtFill = 1;
  for (const row of input.priorBookRows ?? []) {
    const sup = Math.max(0, finiteOr(row.supply, 0));
    // Measure shortages and fill against funded first-choice demand so an
    // insolvent buyer's unfunded orders cannot trigger a physical supply wall.
    const dem = fundedBookFirstChoiceFundedDemand(row);
    if (sup <= 0 && dem <= 0) continue;
    activeGoods += 1;
    if (dem > sup * 1.1) shortCount += 1;
    if (dem > 0) {
      const override = input.unitPriceByCommodity?.get(row.commodity);
      const baseUnit = COMMODITY_BASE_PRICES[row.commodity as CommodityType];
      const unitWeight =
        typeof override === "number" && Number.isFinite(override) && override > 0
          ? override
          : typeof baseUnit === "number" && Number.isFinite(baseUnit) && baseUnit > 0
            ? baseUnit
            : 1;
      const fulfilled = Math.min(dem, Math.max(0, finiteOr(row.filled, Math.min(sup, dem))));
      demandValueSum += dem * unitWeight;
      filledValueSum += fulfilled * unitWeight;
      if (EXTRACTABLE_SET.has(row.commodity)) {
        extDemandValueSum += dem * unitWeight;
        extFilledValueSum += fulfilled * unitWeight;
        const rowFill = clamp01(fulfilled / dem);
        if (rowFill < worstExtFill) worstExtFill = rowFill;
      }
    }
  }
  const shortageGoodShare = activeGoods > 0 ? shortCount / activeGoods : 0;
  const marketFillRate = demandValueSum > 0 ? clamp01(filledValueSum / demandValueSum) : 1;

  let sectorCount = 0;
  let profitableCount = 0;
  let extractionUtilSum = 0;
  let extractionUtilWeightSum = 0;
  for (const s of input.sectors ?? []) {
    if (typeof s.profit === "number" && Number.isFinite(s.profit)) {
      sectorCount += 1;
      if (s.profit >= 0) profitableCount += 1;
    }
    if (typeof s.extractionUtilization === "number" && Number.isFinite(s.extractionUtilization)) {
      const weight =
        s.extractionWeight == null
          ? 1
          : Number.isFinite(s.extractionWeight) && s.extractionWeight > 0
            ? s.extractionWeight
            : 0;
      if (weight > 0) {
        extractionUtilSum += clamp01(s.extractionUtilization) * weight;
        extractionUtilWeightSum += weight;
      }
    }
  }
  const profitableSectorShare = sectorCount > 0 ? profitableCount / sectorCount : 1;
  const extractionCeilingFactor =
    extractionUtilWeightSum > 0 ? extractionUtilSum / extractionUtilWeightSum : 1;

  const walletCash = Math.max(0, finiteOr(input.householdWalletCashAnchor, 0));
  const turnIncome = Math.max(0, finiteOr(input.householdTurnIncomeAnchor, 0));
  const householdWalletTurns = turnIncome > 0 ? walletCash / turnIncome : 0;

  return {
    activeCapacityGdpShare,
    avgPriceRatio,
    medianPriceRatio,
    p90PriceRatio,
    maxPriceRatio,
    shortageGoodShare,
    marketFillRate,
    profitableSectorShare,
    householdWalletTurns,
    laborTightness: Number.isFinite(input.laborTightness)
      ? Math.max(0, finiteOr(input.laborTightness, 0))
      : null,
    laborCoverage: input.laborCoverage,
    extractionCeilingFactor,
    ...(extDemandValueSum > 0
      ? {
          extractableFillRate: clamp01(extFilledValueSum / extDemandValueSum),
          worstExtractableFillRate: clamp01(worstExtFill),
        }
      : {}),
  };
}

export interface ConservedSpendingPowerAllocation {
  walletId: string;
  countryId: string;
  /** Allocated amount in anchor currency, strictly bounded by available externalBroadMoney. */
  amountAnchor: number;
  /** Unfunded shortfall in anchor currency if externalBroadMoney was exhausted. */
  shortfallAnchor: number;
}

/**
 * Allocates household spending-power top-ups strictly within each country's
 * available `centralBanks.externalBroadMoney` (pro rata on binding countries),
 * guaranteeing zero M2 creation and zero overdraft of broad-money reserves.
 */
export function allocateConservedSpendingPower(input: {
  requests: readonly { walletId: string; countryId: string; amountAnchor: number }[];
  availableBroadMoneyAnchorByCountry: ReadonlyMap<string, number>;
}): ConservedSpendingPowerAllocation[] {
  const requestedByCountry = new Map<string, number>();
  for (const r of input.requests) {
    if (!(r.amountAnchor > 0) || !Number.isFinite(r.amountAnchor)) continue;
    requestedByCountry.set(
      r.countryId,
      (requestedByCountry.get(r.countryId) ?? 0) + r.amountAnchor
    );
  }
  const out: ConservedSpendingPowerAllocation[] = [];
  for (const r of [...input.requests].sort((a, b) => (a.walletId < b.walletId ? -1 : 1))) {
    if (!(r.amountAnchor > 0) || !Number.isFinite(r.amountAnchor)) continue;
    const totalReq = requestedByCountry.get(r.countryId) ?? 0;
    const avail = Math.max(
      0,
      finiteOr(input.availableBroadMoneyAnchorByCountry.get(r.countryId), 0)
    );
    const scale = totalReq > 0 ? Math.min(1, avail / totalReq) : 0;
    const allocated = r.amountAnchor * scale;
    out.push({
      walletId: r.walletId,
      countryId: r.countryId,
      amountAnchor: allocated,
      shortfallAnchor: Math.max(0, r.amountAnchor - allocated),
    });
  }
  return out;
}

/**
 * Tapers residual `wideEconomy` buyer orders per country by `(1 - demandScale)`
 * so the background buyer fades smoothly to zero as modeled production reaches
 * 100% of national book GDP.
 */
export function scaleWideEconomyOrdersByCountry(
  orders: readonly PurchaseOrder[],
  factorByCountry: ReadonlyMap<string, number>
): PurchaseOrder[] {
  if (factorByCountry.size === 0) return [...orders];
  const out: PurchaseOrder[] = [];
  for (const order of orders) {
    const factor = order.countryId ? factorByCountry.get(order.countryId) : undefined;
    if (factor === undefined) {
      out.push(order);
      continue;
    }
    const clamped = clamp01(factor);
    if (!(clamped > 0)) continue;
    if (clamped >= 1) {
      out.push(order);
      continue;
    }
    out.push({
      ...order,
      units: order.units * clamped,
      ...(typeof order.maximumSpend === "number"
        ? { maximumSpend: order.maximumSpend * clamped }
        : {}),
    });
  }
  return out;
}
