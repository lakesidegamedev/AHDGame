/**
 * Oversupply cut: when a good is glutted, trim planned output so world supply
 * sits just above what buyers took last turn (sold plus own-site deliveries).
 * No cut after a sold-out turn or one where buyers went short: last turn's
 * take is capped by its supply, so it only measures demand when supply was
 * left over. Cash-starved companies do not count as supply.
 */

import { offtakeUnits, type CaptiveProduct } from "./captiveDeliveryRules";

/** Goods the oversupply cut applies to. */
export const OVERSUPPLY_CUT_COMMODITIES: ReadonlySet<string> = new Set(["financial_services"]);
/** Supply target as a multiple of last turn's sales (10% buffer prevents cobweb shortages). */
export const OVERSUPPLY_TARGET_RATIO = 1.1;
/** Sell-through at or above which last turn counts as healthy: no global cut under 10% unsold. */
export const OVERSUPPLY_SOLD_OUT = 0.9;
/** Deepest cut in one turn (max 15% trim) so a surplus never whipsaws into a shortage. */
export const OVERSUPPLY_MIN_SCALE = 0.85;

export interface OversupplyInput {
  /** Last turn's units offered of the good, world-wide (own-site deliveries included). */
  lastOffered: number;
  /** Last turn's units taken of the good, world-wide: sold plus delivered to the seller's own sites. */
  lastTaken: number;
  /** This turn's planned units of the good, each company's run scaled by its cash cover. */
  plannedSupply: number;
  /**
   * Last turn's buyer pressure on the good: units requested over units delivered,
   * the highest across its books. Above 1 means buyers were left short. Absent: unknown.
   */
  lastBuyerPressure?: number;
}

/** Buyer pressure at or above which last turn counts as short (buyers got under 99%). */
export const OVERSUPPLY_SHORT_PRESSURE = 1 / OVERSUPPLY_SOLD_OUT;

function finite(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

/** A supply target is meaningful only if buyers could reach the surplus. */
export function oversupplyTarget(
  input: Omit<OversupplyInput, "plannedSupply">
): number | undefined {
  const offered = finite(input.lastOffered);
  const taken = finite(input.lastTaken);
  if (!(offered > 0) || !(taken > 0)) return undefined;
  if (taken >= OVERSUPPLY_SOLD_OUT * offered) return undefined;
  // Buyers went short when some goods were out of reach.
  if (finite(input.lastBuyerPressure ?? 0) >= OVERSUPPLY_SHORT_PRESSURE) return undefined;
  return OVERSUPPLY_TARGET_RATIO * taken;
}

/** Share of planned output of the good each producer makes this turn (1 means no cut). */
export function oversupplyScale(input: OversupplyInput): number {
  return supplyScaleForTarget(oversupplyTarget(input), input.plannedSupply);
}

export function supplyScaleForTarget(target: number | undefined, plannedSupply: number): number {
  const planned = finite(plannedSupply);
  if (target === undefined || !(planned > 0)) return 1;
  if (planned <= target) return 1;
  return Math.max(OVERSUPPLY_MIN_SCALE, target / planned);
}

/**
 * Highest buyer pressure on a good across its books, from last turn's
 * `bookPressure` (keys `commodity|book`). Undefined when the good has no entry.
 */
export function buyerPressureOf(
  pressureByLane: Readonly<Record<string, number>> | null | undefined,
  commodity: string
): number | undefined {
  if (!pressureByLane) return undefined;
  const prefix = `${commodity}|`;
  let highest: number | undefined;
  for (const [lane, pressure] of Object.entries(pressureByLane)) {
    if (!lane.startsWith(prefix) || !Number.isFinite(pressure)) continue;
    highest = highest == null ? pressure : Math.max(highest, pressure);
  }
  return highest;
}

/** Share of a company's run its free cash covers, as the settlement scales it; reads low. */
export function cashCoverShare(cash: number, fixedBills: number, variableNeed: number): number {
  const free = (Number.isFinite(cash) ? cash : 0) - finite(fixedBills);
  const need = finite(variableNeed);
  if (!(need > 0)) return 1;
  return Math.max(0, Math.min(1, free / need));
}

/**
 * Whether the last run lost money and left output unsold. Own-site deliveries
 * count at booked value both ways. Such a plant is not held at a full run to
 * supply its own sister sites; one that sold or delivered everything is.
 */
export function lossWithUnsoldOutput(
  receipt:
    | {
        revenue?: number;
        valuationCredit?: number;
        valuationCharge?: number;
        inputsConsumed?: number;
        labourPaid?: number;
        labourArrears?: number;
        otherOperatingPaid?: number;
        otherOperatingArrears?: number;
        idleOperatingCost?: number;
        offeredUnits?: number;
        soldUnits?: number;
        products?: readonly CaptiveProduct[];
      }
    | null
    | undefined
): boolean {
  if (!receipt) return false;
  const n = (x: number | undefined) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const offered = n(receipt.offeredUnits);
  // Own-site deliveries are offered but not sold; they are not unsold output.
  if (!(offered > 0) || offtakeUnits(receipt) >= OVERSUPPLY_SOLD_OUT * offered) return false;
  const siteBill = n(receipt.otherOperatingPaid) + n(receipt.otherOperatingArrears);
  const idle = Math.min(siteBill, Math.max(0, n(receipt.idleOperatingCost)));
  const value = n(receipt.revenue) + n(receipt.valuationCredit);
  const cost =
    n(receipt.inputsConsumed) +
    n(receipt.valuationCharge) +
    n(receipt.labourPaid) +
    n(receipt.labourArrears) +
    siteBill -
    idle;
  return value < cost;
}
