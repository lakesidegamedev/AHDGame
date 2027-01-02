/**
 * Shortage ask step (gameConfig.producerShortageAskStage).
 *
 * Automatic sellers post last turn's clearing price, which is the average of what
 * traded. That loop cannot raise a price: one cheap seller drags the average down
 * and every automatic seller follows, leaving a lane short even when buyers go
 * unfilled.
 *
 * Here a seller that sold out last turn in a lane with unfilled demand asks one
 * step above the clearing. The step grows with unfilled share, is capped per turn,
 * and never passes the price ceiling. A fully-cleared lane gets no step, and a
 * seller with leftover stock gets no step so rejected raises are not repeated.
 *
 * The pressure can come from two books: the world lane the seller posts on, and
 * the funded book of the seller's own country (countryBookPressure). A Canadian
 * producer selling a world-book good posts on the world lane, where a global
 * surplus reads as cleared, while Canadian buyers go unfilled at a far higher
 * price; the home-country reading lets the ask respond to that shortage.
 *
 * Pure: last clearing, reference, pressure and sell-out in, an ask out.
 */

/** Default largest raise in one turn. */
export const SHORTAGE_ASK_DEFAULT_MAX_STEP = 0.06;
/** Hard ceiling on a single turn's shortage ask step even when config requests more. */
export const SHORTAGE_ASK_MAX_STEP_CAP = 0.1;
/** Local supply / demand ratio above which a state market reads as oversupplied. */
export const LOCAL_OVERSUPPLY_RATIO = 1.05;
/** Step per unit of excess pressure (requested / delivered - 1), before the cap. */
export const SHORTAGE_ASK_GAIN = 0.25;
/** Default ceiling as a multiple of the reference price. */
export const SHORTAGE_ASK_DEFAULT_MAX_MULTIPLIER = 3;
/** Requested / delivered at or below this reads as cleared: no step. */
const CLEARED_PRESSURE = 1.02;
/** Ceiling on a buyer country's funded / filled ratio, like lane pressure. */
export const COUNTRY_BOOK_PRESSURE_CAP = 2;

export interface ShortageAskInput {
  /** Last turn's clearing price on this lane. */
  clearingUnitPrice: number;
  /** The output's reference price. */
  referenceUnitPrice: number;
  /** Requested / delivered on this lane last turn (bookPressure); absent = no reading. */
  pressure: number | undefined;
  /** The seller sold all it offered on this line last turn and has nothing left over. */
  soldOut: boolean;
  /** Largest raise in one turn, as a fraction. */
  maxStep?: number;
  /** Ceiling as a multiple of the reference price. */
  maxMultiplier?: number;
  /**
   * This seller's own ask on the lane last turn (producerShortageAskStage >= 2).
   * A sold-out seller steps from the higher of it and the clearing, so one
   * cheap seller's volume in the average cannot hold every raise to a sliver.
   */
  ownAskUnitPrice?: number;
  /**
   * Hold `ownAskUnitPrice` when sold out into a cleared or lightly tight lane
   * (`1 <= pressure <= CLEARED_PRESSURE`). Keeps pure automatic sellers from
   * chasing a cheaper competitor's drag in the lane average.
   */
  holdOwnAskOnSellout?: boolean;
  /**
   * True when this seller's own state/local market is oversupplied (supply >
   * demand * LOCAL_OVERSUPPLY_RATIO) for a non-globally-homogenous good such
   * as energy or state-scoped services. Prevents a sold-out seller in a glutted
   * state from stepping above clearing on aggregated book pressure.
   */
  localOversupplied?: boolean;
}

/** The step this seller may take: 0 unless it sold out into a lane that went short. */
export function shortageAskStep(
  input: Omit<ShortageAskInput, "clearingUnitPrice" | "referenceUnitPrice">
): number {
  const p = input.pressure;
  if (
    !input.soldOut ||
    input.localOversupplied ||
    typeof p !== "number" ||
    !Number.isFinite(p) ||
    !(p > CLEARED_PRESSURE)
  )
    return 0;
  const cap =
    typeof input.maxStep === "number" && input.maxStep > 0
      ? Math.min(input.maxStep, SHORTAGE_ASK_MAX_STEP_CAP)
      : SHORTAGE_ASK_DEFAULT_MAX_STEP;
  return Math.min(cap, SHORTAGE_ASK_GAIN * (p - 1));
}

/** The ask: the clearing, raised by the step, never past the ceiling and never below the clearing. */
export function shortageAsk(input: ShortageAskInput): number {
  const cleared = input.clearingUnitPrice;
  if (!(Number.isFinite(cleared) && cleared > 0)) return cleared;
  if (input.localOversupplied) return cleared;
  const own = input.ownAskUnitPrice;
  const hasHigherOwn = typeof own === "number" && Number.isFinite(own) && own > cleared;
  const step = shortageAskStep(input);
  if (!(step > 0)) {
    const p = input.pressure;
    if (
      input.holdOwnAskOnSellout &&
      input.soldOut &&
      hasHigherOwn &&
      typeof p === "number" &&
      Number.isFinite(p) &&
      p >= 1
    ) {
      return own;
    }
    return cleared;
  }
  // On turn 701 one company sold 36% of world ordnance at 0.88x the clearing while
  // every other seller sold out at 1.1x, so the average and every anchor rose about
  // 2% a turn with buyers 89% unfilled. A seller that sold out at its own ask
  // steps from that ask.
  const clearing = hasHigherOwn ? own : cleared;
  const multiplier =
    typeof input.maxMultiplier === "number" && input.maxMultiplier >= 1
      ? input.maxMultiplier
      : SHORTAGE_ASK_DEFAULT_MAX_MULTIPLIER;
  const reference = input.referenceUnitPrice;
  const ceiling =
    Number.isFinite(reference) && reference > 0 ? reference * multiplier : Number.POSITIVE_INFINITY;
  if (clearing >= ceiling) return clearing;
  return Math.min(ceiling, clearing * (1 + step));
}

/**
 * Flags `${stateId}|${commodity}` keys where local state supply exceeds
 * demand * LOCAL_OVERSUPPLY_RATIO for energy and state-scoped commodities.
 */
export function buildLocalOversuppliedMap(
  stateBalances: ReadonlyMap<string, ReadonlyMap<string, { supply: number; demand: number }>>,
  isLocalScoped: (commodity: string) => boolean
): Record<string, boolean> | undefined {
  const map: Record<string, boolean> = {};
  let found = false;
  for (const [stateId, commodities] of stateBalances) {
    for (const [commodity, bal] of commodities) {
      if (!isLocalScoped(commodity)) continue;
      if (bal.demand > 0 && bal.supply > bal.demand * LOCAL_OVERSUPPLY_RATIO) {
        map[`${stateId}|${commodity}`] = true;
        found = true;
      }
    }
  }
  return found ? map : undefined;
}

/**
 * Funded / filled units per buyer country and commodity last turn, keyed
 * `${countryId}|${commodity}`. A country whose funded buyers went short reads
 * above 1; a fully filled country reads 1 or less. The ratio is funded over
 * filled, so unfunded wish-list orders do not count as shortage, and it is
 * capped at COUNTRY_BOOK_PRESSURE_CAP like lane pressure.
 */
export function countryBookPressure(
  books: readonly {
    countryId: string;
    commodity: string;
    requested?: number;
    funded?: number;
    filled?: number;
  }[]
): Record<string, number> | undefined {
  const map: Record<string, number> = {};
  let found = false;
  for (const row of books) {
    const asked = row.funded ?? row.requested ?? 0;
    const filled = row.filled ?? 0;
    if (!(Number.isFinite(asked) && asked > 0) || !Number.isFinite(filled)) continue;
    map[`${row.countryId}|${row.commodity}`] =
      filled > 0 ? Math.min(COUNTRY_BOOK_PRESSURE_CAP, asked / filled) : COUNTRY_BOOK_PRESSURE_CAP;
    found = true;
  }
  return found ? map : undefined;
}

/**
 * The highest price at which a country's shoppers would still buy everything its own
 * sellers offer, or undefined when they would not buy it all at any price.
 */
export function homeShopperPrice(
  orders: readonly { units: number; maximumUnitPrice: number; maximumSpend?: number }[],
  offeredUnits: number
): number | undefined {
  if (!(offeredUnits > 0)) return undefined;
  let wanted = 0;
  for (const order of [...orders].sort((a, b) => b.maximumUnitPrice - a.maximumUnitPrice)) {
    if (!(order.maximumUnitPrice > 0)) break;
    wanted += Math.min(order.units, (order.maximumSpend ?? Infinity) / order.maximumUnitPrice);
    if (wanted >= offeredUnits) return order.maximumUnitPrice;
  }
  return undefined;
}

/** Builds the producer-market `shortageAsk` config block for a turn. */
export function buildShortageAskConfig(input: {
  pressureByLane: Readonly<Record<string, number>>;
  /** Last turn's funded books per buyer country, for home-country pressure. */
  books?: readonly {
    countryId: string;
    commodity: string;
    requested?: number;
    funded?: number;
    filled?: number;
  }[];
  stateBalances: ReadonlyMap<string, ReadonlyMap<string, { supply: number; demand: number }>>;
  isLocalScoped: (commodity: string) => boolean;
  maxStep?: number | null;
  maxMultiplier?: number | null;
}) {
  const countryPressure = input.books ? countryBookPressure(input.books) : undefined;
  return {
    pressureByLane: input.pressureByLane,
    advertisingFromClearing: true,
    localOversuppliedByStateCommodity: buildLocalOversuppliedMap(
      input.stateBalances,
      input.isLocalScoped
    ),
    ...(countryPressure ? { countryPressureByCountryCommodity: countryPressure } : {}),
    ...(input.maxStep != null ? { maxStep: input.maxStep } : {}),
    ...(input.maxMultiplier != null ? { maxMultiplier: input.maxMultiplier } : {}),
  };
}
