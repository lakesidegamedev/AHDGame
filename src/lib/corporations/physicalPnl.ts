import {
  groupInputCost,
  type GroupInputAllocation,
} from "@/lib/corporations/groups/rules/inputPricing";
/**
 * Physical sector P&L (plants tier, wave P3.5).
 *
 * Replaces the opaque margin formula (`revenue * (1 - effectiveProfitMargin / 100)`)
 * with explicit physical cost lines (`inputsCost`, `laborCost`, `upkeep`,
 * `complianceCost`, `otherOpex`, `financialLegs`, `growthCost`). `otherOpexPerUnitAnchor`
 * is solved once on the first physical-P&L turn so total cost matches the legacy formula,
 * while non-physical margin modifiers ride `policyCredit` (`revenue * pp / 100`).
 * Pure functions in anchor currency per turn (hourly) and output units per turn.
 */

import type { CommodityType } from "@/lib/constants/commodities";
import { DEFAULT_SECTOR_PROFIT_MARGIN_PCT } from "@/lib/corporations/sectorProfitBasis";
import { priceRealizationFactor } from "@/lib/market/priceRealization";
import { plantUtilizationForInputs } from "@/lib/corporations/rules/energyProductivityRamp";

/** One commodity's consumption line for a turn. */
export interface InputLine {
  commodity: CommodityType;
  /** Units consumed this turn. */
  units: number;
  /** Price actually charged per unit (lagged market price, ₳). */
  unitPrice: number;
  /** units × unitPrice, ₳ this turn. */
  cost: number;
}

export interface InputsCostResult {
  /** Σ line.cost, ₳ this turn. */
  total: number;
  lines: InputLine[];
}

/**
 * Merge a country's reachable price ratio onto the world ratio for the plant
 * input bill: takes `min(worldRatio, reachableRatio)` so partitioned markets keep
 * local discounts without charging unrecoverable reachable spikes.
 */
export function capInputPriceRatioAtWorld(
  worldRatio: number | undefined,
  reachableRatio: number
): number {
  if (typeof worldRatio === "number" && Number.isFinite(worldRatio)) {
    return Math.min(worldRatio, reachableRatio);
  }
  return reachableRatio;
}

/**
 * Physical input bill for one sector-turn using realized lagged market prices
 * (`basePrice * clamp(ratio^0.5, 0.7, 1.5)` plus `statePremiums`) so buy/sell
 * damping stays symmetric with revenue.
 */
export function computeInputsCost(args: {
  /**
   * Daily nominal revenue basis for the recipe (₳/day). Under plants this is
   * capacity × mixPrice — the nameplate the recipe rates are expressed against.
   */
  nominalDailyRevenue: number;
  /** Commodity → input rate (share of nominal revenue), tech-scaled. */
  rates: Partial<Record<CommodityType, number>>;
  /** Commodity → base price. */
  basePrices: Readonly<Record<CommodityType, number>>;
  /** Commodity → lagged price ÷ base price. Missing ⇒ 1. */
  priceRatios: ReadonlyMap<CommodityType, number>;
  /** producedUnits ÷ capacity. 1 when capacity is unknown. */
  utilization: number;
  /** Same input-utilization ceiling as the world ledger; defaults to 1. */
  productivityMultiplier?: number;
  /** Production-policy input multiplier (`getInputMultiplier`). */
  inputMultiplier: number;
  /** Turns per game day — converts the daily basis to this turn's bill. */
  turnsPerDay: number;
  /** Mothballed plants are cold: no production, no inputs. */
  mothballed?: boolean;
  /**
   * Commodity → landed-price premium per unit (₳), for the sector's home
   * state. Absent or empty leaves unitPrice unchanged (pre-money-wiring
   * behavior).
   */
  statePremiums?: ReadonlyMap<CommodityType, number>;
  groupAllocations?: ReadonlyMap<CommodityType, GroupInputAllocation>;
}): InputsCostResult {
  const {
    nominalDailyRevenue,
    rates,
    basePrices,
    priceRatios,
    utilization,
    productivityMultiplier = 1,
    inputMultiplier,
    turnsPerDay,
    mothballed,
    statePremiums,
  } = args;
  if (
    mothballed === true ||
    !Number.isFinite(nominalDailyRevenue) ||
    nominalDailyRevenue <= 0 ||
    !(turnsPerDay > 0)
  ) {
    return { total: 0, lines: [] };
  }
  const util = Number.isFinite(utilization)
    ? plantUtilizationForInputs(
        utilization,
        1,
        Number.isFinite(productivityMultiplier) ? productivityMultiplier : 1
      )
    : 1;
  const inputMult = Number.isFinite(inputMultiplier) ? Math.max(0, inputMultiplier) : 1;
  const lines: InputLine[] = [];
  let total = 0;
  for (const key of Object.keys(rates) as CommodityType[]) {
    const rate = rates[key] ?? 0;
    const basePrice = basePrices[key];
    if (!(rate > 0) || !(basePrice > 0)) continue;
    const units = ((nominalDailyRevenue * rate) / basePrice / turnsPerDay) * util * inputMult;
    if (!(units > 0)) continue;
    const ratio = priceRatios.get(key);
    const premium = statePremiums?.get(key);
    // Buy-sell symmetry: the bill prices through the SAME realization function
    // revenue does (clamp(ratio^0.5, 0.7, MAX), priceRealization.ts). Before
    // this, a seller realized at most 1.5x base on a shortage while paying raw
    // linear ratios (2.5-3x) for the same shortage on the buy side, so any
    // recipe with fat input rates went structurally negative the moment the
    // world inflated — regardless of how well the corp was run (corp 445:
    // recipe 0.72 of nameplate billed at ~1.33x nameplate while revenue
    // realized ~1.5x, margin -19.8%). Same damping, same clamp, both legs.
    const unitPrice =
      basePrice * priceRealizationFactor(Number.isFinite(ratio) ? (ratio as number) : null) +
      (Number.isFinite(premium) && (premium as number) > 0 ? premium! : 0);
    const allocation = args.groupAllocations?.get(key);
    const priced = allocation
      ? groupInputCost(units, basePrice, unitPrice, allocation)
      : { cost: units * unitPrice, groupUnits: 0 };
    const cost =
      priced.cost +
      priced.groupUnits * (Number.isFinite(premium) && (premium as number) > 0 ? premium! : 0);
    if (!Number.isFinite(cost)) continue;
    total += cost;
    lines.push({ commodity: key, units, unitPrice: allocation ? cost / units : unitPrice, cost });
  }
  return { total, lines };
}

/**
 * The financial (non-physical) cost legs, charged as ₳ passthrough.
 *
 * These are margin penalties that are NOT claims about what the plant buys —
 * a disaster does not raise the price of steel, it destroys throughput and
 * imposes losses. They are converted from percentage points of revenue to ₳
 * once, here, and added as their own line so they survive the physical rewrite
 * unchanged and stay attributable.
 *
 * Only NEGATIVE (penalty) modifiers become costs; a positive modifier would be
 * a subsidy-shaped thing and belongs in the margin stack the residual carries.
 */
export function computeFinancialLegs(args: {
  hourlyRevenue: number;
  /** Percentage-point margin modifiers that are financial, not physical. */
  marginPenaltyPp: number;
}): number {
  const { hourlyRevenue, marginPenaltyPp } = args;
  if (!Number.isFinite(hourlyRevenue) || hourlyRevenue <= 0) return 0;
  if (!Number.isFinite(marginPenaltyPp) || marginPenaltyPp >= 0) return 0;
  return hourlyRevenue * (-marginPenaltyPp / 100);
}

/*
 * Solve the calibration residual: whatever the physical model cannot name
 * is the sector's other operating cost, expressed per output unit so it
 * scales with production, not revenue.
 * Returns null when there is no production to divide by; caller defers.
 * The residual may be negative; not clamped, so the identity holds.
 */
export function solveOtherOpexPerUnit(args: {
  marginFormulaCost: number;
  laborCost: number;
  inputsCost: number;
  financialLegs: number;
  producedUnits: number;
}): number | null {
  const { marginFormulaCost, laborCost, inputsCost, financialLegs, producedUnits } = args;
  if (!(producedUnits > 0) || !Number.isFinite(producedUnits)) return null;
  const residual = marginFormulaCost - laborCost - inputsCost - financialLegs;
  if (!Number.isFinite(residual)) return null;
  return residual / producedUnits;
}

/**
 * Calibration-time policy charge inside a legacy `otherOpexPerUnitAnchor` (`hourlyRevenue *
 * (neutralBasis - anchorMarginBasis)`). Cancels the live `policyCredit` on the calibration
 * state so only subsequent policy changes move profit (must not be scaled by a basis ratio).
 */
export function legacyAnchorPolicyCharge(args: {
  hourlyRevenue: number;
  neutralBasis: number;
  anchorMarginBasis: number | null | undefined;
}): number {
  const { hourlyRevenue, neutralBasis, anchorMarginBasis } = args;
  if (typeof anchorMarginBasis !== "number" || !Number.isFinite(anchorMarginBasis)) return 0;
  if (!Number.isFinite(neutralBasis) || !Number.isFinite(hourlyRevenue)) return 0;
  const stack = neutralBasis - anchorMarginBasis;
  if (Math.abs(stack) < 1e-9) return 0;
  return hourlyRevenue * stack;
}

/**
 * Rescale a held `otherOpexPerUnitAnchor` across a strategy retool by `1 / rescaleRatio`
 * so `anchor * units` stays invariant when unit definitions shift. Returns null when
 * no anchor exists or the ratio is degenerate so the caller recalibrates on next production.
 */
export function rescaleOtherOpexAnchorForRetool(
  anchor: number | null | undefined,
  rescaleRatio: number
): number | null {
  if (typeof anchor !== "number" || !Number.isFinite(anchor)) return null;
  if (!Number.isFinite(rescaleRatio) || rescaleRatio <= 0) return null;
  const rescaled = anchor / rescaleRatio;
  return Number.isFinite(rescaled) ? rescaled : null;
}

/**
 * Owner-chosen idle capacity units (`max(0, capacity - producedUnits / involuntaryThrottle)`):
 * excludes involuntary throttles (already priced in `throughputFactor` on the revenue side)
 * and returns 0 when fully halted (`involuntaryThrottle <= 0`).
 */
export function ownerIdleUnits(args: {
  capacity: number;
  producedUnits: number;
  /** Product of the production legs the owner did not choose. */
  involuntaryThrottle: number;
}): number {
  const { capacity, producedUnits, involuntaryThrottle } = args;
  if (!Number.isFinite(capacity) || capacity <= 0) return 0;
  if (!Number.isFinite(involuntaryThrottle) || involuntaryThrottle <= 0) return 0;
  // Capped at 1: a "throttle" above 1 is a boost, and dividing by it would
  // MANUFACTURE idle units out of a productivity gain. Only a genuine
  // restriction may narrow the base.
  const throttle = Math.min(1, involuntaryThrottle);
  const produced = Number.isFinite(producedUnits) ? Math.max(0, producedUnits) : 0;
  const couldHaveRun = Math.min(capacity, produced / throttle);
  const idle = capacity - couldHaveRun;
  return Number.isFinite(idle) ? Math.max(0, idle) : 0;
}

/**
 * Ceiling on the anchored per-unit idle-upkeep basis (healthy sector cost share)
 * so negative derived margins never pay out or amplify fixed-cost upkeep.
 */
export const IDLE_UPKEEP_BASIS_MAX = 1 - DEFAULT_SECTOR_PROFIT_MARGIN_PCT / 100;

export function idleUpkeepUnitPrice(args: {
  mixPrice: number;
  turnsPerDay: number;
  /** Held `1 − margin/100` from the sector's first plants turn, when present. */
  anchoredMarginBasis: number | null | undefined;
  /** Live `1 − margin/100`, used only when there is no anchor yet. */
  liveMarginBasis: number;
}): number {
  const { mixPrice, turnsPerDay, anchoredMarginBasis, liveMarginBasis } = args;
  if (!Number.isFinite(mixPrice) || mixPrice <= 0) return 0;
  if (!Number.isFinite(turnsPerDay) || turnsPerDay <= 0) return 0;
  const raw =
    typeof anchoredMarginBasis === "number" && Number.isFinite(anchoredMarginBasis)
      ? anchoredMarginBasis
      : liveMarginBasis;
  const basis = Number.isFinite(raw) ? Math.max(0, Math.min(IDLE_UPKEEP_BASIS_MAX, raw)) : 0;
  return (mixPrice / turnsPerDay) * basis;
}

/** The assembled physical cost stack for one sector-turn. */
export interface PhysicalPnl {
  inputsCost: number;
  laborCost: number;
  upkeep: number;
  complianceCost: number;
  otherOpex: number;
  financialLegs: number;
  growthCost: number;
  /**
   * The policy/tech margin stack (subsidies, tariffs, home location, state
   * metrics, SOE efficiency, tech marginBonus, …) as ₳ this turn:
   * `hourlyRevenue × policyPp / 100`. Positive is a credit (reduces cost),
   * negative a charge. This replaced the drift factor on `otherOpex` as the
   * carrier for non-physical margin modifiers: the drift ratio INVERTED on any
   * sector whose calibrated residual was negative (a margin bonus shrank the
   * credit and raised cost — live on 82% of prod sectors when found), while a
   * revenue-proportional line is monotone in the modifier by construction.
   */
  policyCredit: number;
  /**
   * The like-for-like replacement of the old `grossMaintenance` line:
   * inputs + labor + otherOpex + financialLegs. Upkeep, compliance and growth
   * are NOT in it — they were separate lines before this wave too, and the
   * derived margin below has to compare against the same thing the margin
   * formula described.
   */
  operatingCost: number;
  /** Every line: what the corp actually pays this turn. */
  totalCost: number;
  profit: number;
  /**
   * True when the calibrated residual was a CREDIT larger than every named
   * cost line put together and was clamped to them. See
   * `clampOtherOpexCredit`: a sector can never be paid to run, so the credit
   * may cancel the inputs, labour, upkeep, compliance, financial and growth
   * bills, and not one anchor more. The stored `otherOpex` is the clamped
   * figure; the raw anchor-times-units product is on `otherOpexUncapped`.
   */
  otherOpexCreditCapped: boolean;
  otherOpexUncapped: number;
  /**
   * The DERIVED margin. Under plants `effectiveProfitMargin` is an OUTPUT of
   * the cost model, not an input to it — see `assemblePhysicalPnl`.
   */
  derivedMarginPct: number;
  /** `100 x profit / revenue`: margin over the full cost stack, uncapped. */
  netMarginPct: number;
}

/**
 * Bound the calibration residual when it is a CREDIT.
 *
 * `solveOtherOpexPerUnit` stores a negative residual PER UNIT and re-multiplies
 * it by `producedUnits` every turn. That credit scales on its own whenever the
 * unit count or unit economics move, so a sector can book profit far above
 * revenue. Invariant enforced here: a plant can never be paid to run. The
 * credit may cancel the bills it was calibrated against (net of policy credit)
 * and not one anchor more, so total cost is never negative. A positive
 * residual, or a credit that leaves total cost at or above zero, is untouched,
 * so the calibration identity still holds wherever it held honestly.
 */
export function clampOtherOpexCredit(args: {
  otherOpex: number;
  inputsCost: number;
  laborCost: number;
  financialLegs: number;
  upkeep: number;
  complianceCost: number;
  growthCost: number;
  policyCredit?: number;
}): number {
  const { otherOpex, inputsCost, laborCost, financialLegs, upkeep, complianceCost, growthCost } =
    args;
  if (!Number.isFinite(otherOpex) || otherOpex >= 0) return otherOpex;
  const policyCredit = Number.isFinite(args.policyCredit) ? (args.policyCredit as number) : 0;
  const namedBills =
    Math.max(0, inputsCost) +
    Math.max(0, laborCost) +
    Math.max(0, financialLegs) +
    Math.max(0, upkeep) +
    Math.max(0, complianceCost) +
    Math.max(0, growthCost) -
    Math.max(0, policyCredit);
  const floor = Number.isFinite(namedBills) && namedBills > 0 ? -namedBills : 0;
  return otherOpex < floor ? floor : otherOpex;
}

/**
 * Assemble physical P&L lines into profit and derive `derivedMarginPct = 100 * (1 - operatingCost / revenue)`
 * (using operatingCost to stay continuous with legacy `effectiveMargin`; 0 at zero revenue).
 */
export function assemblePhysicalPnl(args: {
  hourlyRevenue: number;
  inputsCost: number;
  laborCost: number;
  upkeep: number;
  complianceCost: number;
  otherOpex: number;
  financialLegs: number;
  /** Matched internal rebate after the existing subsidy and residual caps. */
  internalSupplyDiscountCost?: number;
  growthCost: number;
  policyCredit: number;
}): PhysicalPnl {
  const { hourlyRevenue, inputsCost, laborCost, upkeep, complianceCost, financialLegs } = args;
  const { growthCost } = args;
  let { otherOpex } = args;
  const otherOpexUncapped = otherOpex;
  // Policy credit offsets bills; it cannot exceed them. Without this cap a
  // sector whose policy stack outran its costs booked a NEGATIVE total cost and
  // a profit above revenue (a live technology sector: revenue 3,694, credit
  // 1,628, total cost -270, profit 3,965). The other-opex clamp below only
  // engages when other opex itself is a credit, so this path slipped past it.
  // `policyCredit` may itself be negative (a net penalty); only the credit
  // side is bounded.
  const billsForCredit =
    inputsCost +
    laborCost +
    financialLegs +
    Math.max(0, otherOpex) +
    upkeep +
    complianceCost +
    growthCost;
  const policyCredit =
    args.policyCredit > 0
      ? Math.min(args.policyCredit, Math.max(0, billsForCredit))
      : args.policyCredit;
  const clampedOtherOpex = clampOtherOpexCredit({
    otherOpex,
    inputsCost,
    laborCost,
    financialLegs,
    upkeep,
    complianceCost,
    growthCost,
    policyCredit,
  });
  const otherOpexCreditCapped = clampedOtherOpex !== otherOpex;
  otherOpex = clampedOtherOpex;
  // `policyCredit` sits inside operatingCost (as a credit) so the derived
  // margin keeps the same scope the old `effectiveMargin` had — the modifier
  // stack was part of that number, and margin readers expect it there.
  const internalSupplyDiscountCost = Number.isFinite(args.internalSupplyDiscountCost)
    ? (args.internalSupplyDiscountCost ?? 0)
    : 0;
  const operatingCost =
    inputsCost + laborCost + otherOpex + financialLegs - policyCredit + internalSupplyDiscountCost;
  const totalCost = operatingCost + upkeep + complianceCost + growthCost;
  const profit = hourlyRevenue - totalCost;
  const derivedMarginPct =
    Number.isFinite(hourlyRevenue) && hourlyRevenue > 0
      ? Math.min(100, 100 * (1 - operatingCost / hourlyRevenue))
      : 0;
  // Net margin over EVERY cost line, upkeep, compliance and growth included.
  // `derivedMarginPct` deliberately keeps the old operating scope so existing
  // readers see no step; this is the number that tells a player the sector is
  // actually losing money (a healthcare plant read 30 percent operating margin
  // against 8.1M of upkeep on 3.3M of revenue).
  const netMarginPct =
    Number.isFinite(hourlyRevenue) && hourlyRevenue > 0 ? (100 * profit) / hourlyRevenue : 0;
  return {
    inputsCost,
    laborCost,
    upkeep,
    complianceCost,
    otherOpex,
    financialLegs: financialLegs + internalSupplyDiscountCost,
    growthCost,
    policyCredit,
    operatingCost,
    totalCost,
    profit,
    derivedMarginPct,
    netMarginPct,
    otherOpexCreditCapped,
    otherOpexUncapped,
  };
}
