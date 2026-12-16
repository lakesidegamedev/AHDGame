import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { priceRealizationFactor } from "@/lib/market/priceRealization";

/**
 * Cost to a plant to build one lot, and what a minister may pay for it.
 *
 * Payment must be MARGIN: crediting the full contract price with no cost behind it
 * is pure cash creation.
 *
 * Pure by design so the client award form can import it without pulling `mongodb`
 * into the bundle.
 */

/**
 * Revenue a plant must book to produce one lot (`1 / sum(supplyRate_c / basePrice_c)`).
 * Reads `COMMODITY_BASE_PRICES` directly to stay identical to `rawLotsFromSector`;
 * returns null for non-supplying strategies (e.g. `cyber`), which callers must reject.
 */
export function revenueBasisPerLot(strategyId: string | undefined | null): number | null {
  const strategy = SECTOR_STRATEGIES.defense.find((s) => s.id === (strategyId ?? "standard"));
  if (!strategy) return null;
  let perRevenue = 0;
  for (const [commodity, rate] of Object.entries(strategy.supply)) {
    const base = COMMODITY_BASE_PRICES[commodity as CommodityType] ?? 0;
    if (!(base > 0) || !((rate as number) > 0)) continue;
    perRevenue += (rate as number) / base;
  }
  if (!(perRevenue > 0)) return null;
  return 1 / perRevenue;
}

/**
 * Commodity input bill for one lot priced via `priceRealizationFactor(ratio_i)` for
 * buy-sell market symmetry (missing `priceRatios` default to ratio 1 for award quoting).
 */
export function lotInputCost(
  strategyId: string | undefined | null,
  priceRatios?: ReadonlyMap<CommodityType, number>
): number | null {
  const basis = revenueBasisPerLot(strategyId);
  if (basis == null) return null;
  const strategy = SECTOR_STRATEGIES.defense.find((s) => s.id === (strategyId ?? "standard"));
  if (!strategy) return null;
  let share = 0;
  for (const [commodity, rate] of Object.entries(strategy.demand)) {
    if (!((rate as number) > 0)) continue;
    const ratio = priceRatios?.get(commodity as CommodityType);
    share += (rate as number) * priceRealizationFactor(Number.isFinite(ratio) ? ratio! : null);
  }
  return basis * share;
}

/** Flat overhead share of input cost, retained only for grandfathered legacy contracts. */
export const LOT_OVERHEAD_SHARE_OF_INPUTS = 0.35;

/**
 * Grandfathered legacy lot production cost (input bill + flat overhead share).
 * Kept only for pre-margin contracts selected by `DefenceContract.costBasis`;
 * new awards must use `lotProductionCost` instead.
 */
export function legacyLotProductionCost(
  strategyId: string | undefined | null,
  priceRatios?: ReadonlyMap<CommodityType, number>
): number | null {
  const inputs = lotInputCost(strategyId, priceRatios);
  if (inputs == null) return null;
  return inputs * (1 + LOT_OVERHEAD_SHARE_OF_INPUTS);
}

/**
 * The build cost that settles a given contract, on the economics it was signed under.
 *
 * THE grandfather rule, in one place so the delivery sweep and every order-book view agree.
 * A CEO's displayed margin must be the margin they are actually paid, or the order book lies
 * about a deal the player cannot renegotiate.
 */
export function contractLotProductionCost(
  contract: { costBasis?: "margin"; pricePerLot: number },
  strategyId: string | undefined | null,
  priceRatios?: ReadonlyMap<CommodityType, number>
): number | null {
  return contract.costBasis === "margin"
    ? lotProductionCost(strategyId, contract.pricePerLot, priceRatios)
    : legacyLotProductionCost(strategyId, priceRatios);
}

/**
 * Target operating margin for a defence prime on a lot it builds to order.
 *
 * Price is set by `lotPrice` (GDP-anchored); production cost is that price
 * less this margin. Cost is derived from price, not built up from the
 * commodity recipe, or a delivered lot would consume almost nothing.
 *
 * A supplier fronts the commodity bill and a bond before the first delivery, so the margin
 * also pays for that working capital. 25% is ten points above the old target and well above
 * the 12% `MIN_CONTRACT_MARGIN` floor, so the negotiable band is a real range.
 */
export const TARGET_SUPPLIER_MARGIN = 0.25;

/**
 * Bounds on how far the commodity market may move a lot's build cost from its nominal share.
 *
 * Mirrors `priceRealizationFactor`'s own clamp, for the same buy-sell symmetry reason: a
 * supplier that sells into a damped, clamped market must buy from the same one. It also stops
 * a broken or half-seeded price book turning into an absurd cost, which under a cost-anchored
 * band would become an absurd price.
 */
export const LOT_COST_INDEX_MIN = 0.7;
export const LOT_COST_INDEX_MAX = 1.5;

/**
 * Ratio of current input prices to the nominal recipe (1.0 in a calm market).
 * Uses a ratio rather than `lotInputCost`'s absolute level because base-price
 * units cancel cleanly across both modern and era-scaled commodity books.
 */
export function lotCostIndex(
  strategyId: string | undefined | null,
  priceRatios?: ReadonlyMap<CommodityType, number>
): number | null {
  const nominal = lotInputCost(strategyId);
  if (nominal == null || !(nominal > 0)) return null;
  const live = lotInputCost(strategyId, priceRatios);
  if (live == null || !Number.isFinite(live)) return null;
  return Math.min(LOT_COST_INDEX_MAX, Math.max(LOT_COST_INDEX_MIN, live / nominal));
}

/**
 * What one lot costs its builder, in the same units as the contract price.
 *
 * `lotPrice` is what the lot sells for: at award that is the GDP anchor, and at DELIVERY it
 * is the contract's own stored `pricePerLot`, so a signed order keeps the margin it was
 * struck at even if the anchor has moved since.
 *
 * Returns null for a line that builds no materiel (`cyber`, or a non-defence sector) or an
 * unusable price. Callers must refuse rather than treat it as free.
 */
export function lotProductionCost(
  strategyId: string | undefined | null,
  lotPrice: number,
  priceRatios?: ReadonlyMap<CommodityType, number>
): number | null {
  if (!(lotPrice > 0) || !Number.isFinite(lotPrice)) return null;
  const index = lotCostIndex(strategyId, priceRatios);
  if (index == null) return null;
  // Capped, so a shortage SQUEEZES THE SUPPLIER'S MARGIN and never raises the bill to the
  // taxpayer. Without the cap a shock of barely 5% pushed cost x MIN_CONTRACT_MARGIN above the
  // GDP anchor, the band inverted, and the floor became a price ABOVE the ceiling the anchor is
  // supposed to be. At the cap the margin has fallen to exactly the floor markup and stops:
  // the contract stays writable at the anchor and the supplier absorbs the rest, which is the
  // right side of that trade to put the pain on.
  const share = Math.min((1 - TARGET_SUPPLIER_MARGIN) * index, MAX_COST_SHARE_OF_PRICE);
  return lotPrice * share;
}

/**
 * The margin a contract must clear over production cost before it may be written.
 *
 * A floor, not a target: at 12% a supplier that wins on price still makes money, so the
 * cheap-mass doctrine is a real choice rather than a way to bankrupt your own arms industry.
 */
export const MIN_CONTRACT_MARGIN = 0.12;
/**
 * The most of a lot's price that its build cost may consume, whatever the commodity market
 * does.
 *
 * Set so the price floor lands exactly ON the GDP anchor rather than above it:
 * `cost x (1 + MIN_CONTRACT_MARGIN) = price` at this share. Past it the band would invert, and
 * a "floor" higher than the anchor is not a floor at all, it is the taxpayer funding a
 * shortage. A supplier squeezed this hard still clears the minimum contract margin.
 */
export const MAX_COST_SHARE_OF_PRICE = 1 / (1 + MIN_CONTRACT_MARGIN);

/**
 * The most a contract may mark a lot up over what it costs to build.
 *
 * A backstop, not the working ceiling: the GDP anchor is normally tighter. This
 * exists so a changed or mis-seeded cost model cannot let price float orders of
 * magnitude above build cost.
 */
export const MAX_CONTRACT_MARGIN = 1.0;

/**
 * How grade (0..3) scales what a lot costs to build and what it is worth.
 *
 * One dial, two ends. A grade-0 lot is cheap tin: it costs less to build and is worth less,
 * so a minister buying mass gets more of it per unit of appropriation. A grade-3 lot costs
 * more and prices higher. The arsenal side needs no second dial - grade already lands as
 * `techTier` on the equipped unit, and `techPowerMult` already turns tier into combat
 * effectiveness, so cheap-mass and premium doctrines fall out of the price band alone.
 */
export const GRADE_PRICE_SCALE: Record<0 | 1 | 2 | 3, number> = {
  0: 0.7,
  1: 0.85,
  2: 1.0,
  3: 1.25,
};

/** Grade normalized into the 0..3 band the arsenal and the price scale both use. */
export function normalizeGrade(grade: number | undefined | null): 0 | 1 | 2 | 3 {
  if (typeof grade !== "number" || !Number.isFinite(grade)) return 3;
  return Math.max(0, Math.min(3, Math.round(grade))) as 0 | 1 | 2 | 3;
}

export interface LotPriceBand {
  /** Production cost of one lot at this grade - what the plant is out of pocket. */
  productionCost: number;
  /** Lowest price a contract may be written at: cost plus `MIN_CONTRACT_MARGIN`. */
  floor: number;
  /**
   * Highest price a contract may be written at: cost plus `MAX_CONTRACT_MARGIN`, and never
   * above the grade-scaled GDP anchor.
   */
  ceiling: number;
  /** What the price defaults to when the minister does not set one. */
  suggested: number;
}

/**
 * Price band a minister may set per lot, anchored to GDP-scaled `anchorPrice` and
 * `TARGET_SUPPLIER_MARGIN`. Not retroactive once `pricePerLot` is stored at award;
 * callers must reject a null band rather than treating bounds as unrestricted.
 */
export function lotPriceBand(input: {
  anchorPrice: number;
  productionCost: number;
  grade: number;
}): LotPriceBand | null {
  const { anchorPrice, productionCost } = input;
  if (!(anchorPrice > 0) || !Number.isFinite(productionCost) || productionCost < 0) return null;
  const grade = normalizeGrade(input.grade);
  const scale = GRADE_PRICE_SCALE[grade];

  const gradedCost = productionCost * scale;
  const floor = Math.max(1, Math.ceil(gradedCost * (1 + MIN_CONTRACT_MARGIN)));
  // The anchor is the designed price and normally the binding ceiling; the cost backstop only
  // takes over if cost is ever mis-derived, and guarantees a price can never again sit orders
  // of magnitude above what building the lot consumed.
  const anchorCeiling = Math.round(anchorPrice * scale);
  const costCeiling = Math.round(gradedCost * (1 + MAX_CONTRACT_MARGIN));
  const ceiling = Math.max(floor, Math.min(anchorCeiling, costCeiling));
  // Grossing the graded cost back up by the same margin it was derived with lands exactly on
  // the anchor in a calm market, so leaving the price blank quotes the designed figure. In a
  // shortage it rises with cost and the ceiling caps it; if inputs run away far enough the
  // floor overtakes it and the floor wins, because nothing may be written below cost.
  const suggested = Math.max(
    floor,
    Math.min(ceiling, Math.round(gradedCost / (1 - TARGET_SUPPLIER_MARGIN)))
  );
  return { productionCost: gradedCost, floor, ceiling, suggested };
}

/**
 * How many production lines a defence plant runs, and therefore how finely a CEO can split
 * it across orders.
 *
 * A fixed four rather than a figure derived from revenue or capital stock: allocation is a
 * STANDING decision a CEO makes once, and a slot count that moved with last turn's revenue
 * would silently invalidate it every turn. Four divides cleanly by the one and two component
 * counts every defence strategy has.
 */
export const DEFENCE_FACTORY_SLOTS_PER_PLANT = 4;

/**
 * The default slot allocation for a new contract on a plant serving `componentCount` domains.
 *
 * Chosen so an unconfigured contract delivers EXACTLY what it delivered before slots existed:
 * throughput is `rawLots × assigned / SLOTS`, and `SLOTS / componentCount` slots reproduces
 * the old `rawLots / componentCount` split. Clamped to what is actually free, so a second
 * order on a plant takes what is left rather than overcommitting it.
 */
export function defaultFactoryAllocation(componentCount: number, freeSlots: number): number {
  const share = Math.floor(DEFENCE_FACTORY_SLOTS_PER_PLANT / Math.max(1, componentCount));
  return Math.max(0, Math.min(freeSlots, Math.max(1, share)));
}

/**
 * Lines a newly awarded contract should open on.
 *
 * Private suppliers keep the even-split default: the CEO can re-allocate afterwards.
 * A National Corporation has no player CEO, so that lever is dead and a
 * two-domain plant would stay at half throughput forever. State industry therefore
 * takes every free line at award.
 */
export function awardFactoryAllocation(input: {
  componentCount: number;
  freeSlots: number;
  stateOwned: boolean;
}): number {
  if (input.stateOwned) return Math.max(0, input.freeSlots);
  return defaultFactoryAllocation(input.componentCount, input.freeSlots);
}

/**
 * Lots produced per turn by a contract's assigned lines: splits `rawLots` by slot
 * share (`assigned / SLOTS`) so multi-contract plants cannot be double-booked.
 */
/** Turns a board order must take from signing, however fast the plant. */
export const MIN_BOARD_ORDER_TURNS = 10;

/** Most lots a board order may take in one turn, so it cannot close before the minimum. */
export function boardOrderLotsPerTurnCap(lotsOrdered: number): number {
  return Math.max(1, Math.ceil(Math.max(1, lotsOrdered) / MIN_BOARD_ORDER_TURNS));
}

export function contractLotsThisTurn(rawLots: number, assignedFactories: number): number {
  if (!(rawLots > 0)) return 0;
  const assigned = Math.max(
    0,
    Math.min(DEFENCE_FACTORY_SLOTS_PER_PLANT, Math.floor(assignedFactories))
  );
  if (assigned <= 0) return 0;
  return (rawLots * assigned) / DEFENCE_FACTORY_SLOTS_PER_PLANT;
}
