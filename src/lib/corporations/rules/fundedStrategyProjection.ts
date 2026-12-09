/**
 * Live funded strategy projection: estimates each candidate strategy's
 * revenue, margin and net profit delta from live commodity prices, input/output
 * recipes and post-retool capacity instead of legacy balance modifiers.
 *
 * Pure: plain data in, plain data out.
 */
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";

export interface FundedStrategyInput {
  id: string;
  isCurrent: boolean;
  supply: Partial<Record<CommodityType, number>>;
  demand: Partial<Record<CommodityType, number>>;
  capacityRescaleRatio: number;
}

export interface FundedStrategyBaseline {
  /** Current settled or realized revenue per turn (same currency as prices). */
  currentRevenuePerTurn: number;
  /** Current settled operating cost per turn (inputs + wages + upkeep + surcharges). */
  currentTotalCostPerTurn: number;
  /** Current settled input cost per turn. */
  currentInputCostPerTurn: number;
  /** Current sector's effective supply recipe rates. */
  currentSupply: Partial<Record<CommodityType, number>>;
  /** Current sector's effective demand recipe rates. */
  currentDemand: Partial<Record<CommodityType, number>>;
  /** Live market/clearing unit price per commodity (anchor per unit). */
  priceByCommodity: ReadonlyMap<CommodityType, number>;
  /** Reference nominal daily revenue (anchor) used to turn recipe rates into units. */
  nominalDailyRevenue: number;
  /** Scale factor converting anchor money into display currency (1 if anchor). */
  anchorToDisplay?: number;
}

export interface FundedStrategyProjection {
  /** Projected revenue per turn in display currency. */
  projectedRevenuePerTurn: number;
  /** Projected operating profit per turn in display currency. */
  projectedProfitPerTurn: number;
  /** Projected operating margin percentage (-999..100). */
  projectedMarginPct: number;
  /** Margin percentage point delta vs the current strategy. */
  marginDelta: number;
  /** Fractional revenue change vs the current strategy (0.12 = +12%). */
  realizationDelta: number | null;
  /** Signed net operating profit delta per turn vs current strategy (display currency). */
  netProfitDeltaPerTurn: number;
}

function recipeBasketValuePerTurn(
  rates: Partial<Record<CommodityType, number>>,
  nominalDailyRevenue: number,
  priceByCommodity: ReadonlyMap<CommodityType, number>
): number {
  if (!(nominalDailyRevenue > 0)) return 0;
  let total = 0;
  for (const [commodity, rate] of Object.entries(rates) as [CommodityType, number][]) {
    if (!Number.isFinite(rate) || rate <= 0) continue;
    const basePrice = COMMODITY_BASE_PRICES[commodity];
    if (!(basePrice > 0)) continue;
    const livePrice = priceByCommodity.get(commodity);
    const unitPrice =
      typeof livePrice === "number" && Number.isFinite(livePrice) && livePrice > 0
        ? livePrice
        : basePrice;
    const unitsPerTurn = (nominalDailyRevenue * rate) / basePrice / TURNS_PER_DAY;
    total += unitsPerTurn * unitPrice;
  }
  return total;
}

export function projectFundedStrategy(
  candidate: FundedStrategyInput,
  baseline: FundedStrategyBaseline
): FundedStrategyProjection {
  const curRev = Math.max(
    0,
    Number.isFinite(baseline.currentRevenuePerTurn) ? baseline.currentRevenuePerTurn : 0
  );
  const curCost = Math.max(
    0,
    Number.isFinite(baseline.currentTotalCostPerTurn) ? baseline.currentTotalCostPerTurn : 0
  );
  const curProfit = curRev - curCost;
  const curMargin = curRev > 0 ? (curProfit / curRev) * 100 : 0;

  if (candidate.isCurrent) {
    return {
      projectedRevenuePerTurn: Math.round(curRev),
      projectedProfitPerTurn: Math.round(curProfit),
      projectedMarginPct: Math.round(curMargin * 10) / 10,
      marginDelta: 0,
      realizationDelta: 0,
      netProfitDeltaPerTurn: 0,
    };
  }

  const rescale =
    Number.isFinite(candidate.capacityRescaleRatio) && candidate.capacityRescaleRatio > 0
      ? candidate.capacityRescaleRatio
      : 1;
  const curOutBasket = recipeBasketValuePerTurn(
    baseline.currentSupply,
    baseline.nominalDailyRevenue,
    baseline.priceByCommodity
  );
  const candOutBasket =
    recipeBasketValuePerTurn(
      candidate.supply,
      baseline.nominalDailyRevenue,
      baseline.priceByCommodity
    ) * rescale;

  const curInBasket = recipeBasketValuePerTurn(
    baseline.currentDemand,
    baseline.nominalDailyRevenue,
    baseline.priceByCommodity
  );
  const candInBasket =
    recipeBasketValuePerTurn(
      candidate.demand,
      baseline.nominalDailyRevenue,
      baseline.priceByCommodity
    ) * rescale;

  // Scale current realized revenue by the candidate's live output basket ratio
  // so actual sell-through, own-site share and plant utilization carry over cleanly.
  const revRatio = curOutBasket > 0 ? candOutBasket / curOutBasket : rescale;
  const projRev = curRev > 0 ? curRev * revRatio : candOutBasket * (baseline.anchorToDisplay ?? 1);

  const curInputs = Math.max(
    0,
    Math.min(
      curCost,
      Number.isFinite(baseline.currentInputCostPerTurn) ? baseline.currentInputCostPerTurn : 0
    )
  );
  const nonInputCost = Math.max(0, curCost - curInputs);
  const inputRatio = curInBasket > 0 ? candInBasket / curInBasket : rescale;
  const projInputs =
    curInputs > 0 ? curInputs * inputRatio : candInBasket * (baseline.anchorToDisplay ?? 1);
  const projCost = nonInputCost + projInputs;
  const projProfit = projRev - projCost;
  const projMargin = projRev > 0 ? (projProfit / projRev) * 100 : 0;
  const realizationDelta = curRev > 0 ? Math.round((projRev / curRev - 1) * 1000) / 1000 : null;

  return {
    projectedRevenuePerTurn: Math.round(projRev),
    projectedProfitPerTurn: Math.round(projProfit),
    projectedMarginPct: Math.round(projMargin * 10) / 10,
    marginDelta: Math.round((projMargin - curMargin) * 10) / 10,
    realizationDelta,
    netProfitDeltaPerTurn: Math.round(projProfit - curProfit),
  };
}
