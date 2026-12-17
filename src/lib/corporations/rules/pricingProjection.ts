/**
 * Interactive pricing posture projection: estimates next-turn outside unit
 * sales, revenue and operating profit using the funded market's exact
 * price-preference curve (`allocatePreferenceGroups`) and commodity price
 * elasticity (`demandElasticity`) while holding competing sellers at last
 * turn's asking prices.
 *
 * Pure: plain data in, plain data out.
 */
import {
  allocatePreferenceGroups,
  DEMAND_CURVE_PRICE_SENSITIVITY,
  type PreferenceGroup,
} from "@/lib/market/producerMarket/demandCurveRules";
import { costPlusAsk } from "@/lib/market/costPlusPricing/rules";
import { demandElasticity } from "@/lib/market/rules/demandCurve";

export type PricingMarketTag = "Tight" | "Balanced" | "Glut";

export interface RivalOfferBucket {
  unitPrice: number;
  units: number;
  factor?: number;
}

export interface PricingProjectionOutputInput {
  commodity: string;
  label: string;
  /** Regional/book clearing price (last turn). */
  marketUnitPrice: number;
  /** Average price this sector was actually paid last turn (falls back to market). */
  paidUnitPrice?: number | null;
  /** Last run's operating unit cost for this output (anchor per unit). */
  unitCost?: number | null;
  /** Outside units offered last turn (total offered minus own-site deliveries). */
  offeredUnits: number;
  /** Outside units sold last turn. */
  soldUnits: number;
  /** Book demand-to-supply ratio last turn (e.g. 1.05 tight, 0.81 glut). */
  bookDemandRatio?: number | null;
  /** Competing offers in the same reachable book (grouped by price). */
  rivals?: readonly RivalOfferBucket[];
  /** This company's preference factor from brand/quality (default 1). */
  sellerFactor?: number;
}

export interface PricingProjectionRow {
  commodity: string;
  label: string;
  marketTag: PricingMarketTag;
  marketUnitPrice: number;
  unitCost: number | null;
  newAsk: number;
  vsMarketPct: number;
  offeredUnits: number;
  lastSoldUnits: number;
  estSoldUnits: number;
  fillPct: number;
  unitDelta: number;
  unitDeltaPct: number;
  baseRevenue: number;
  estRevenue: number;
  revDelta: number;
  runCost: number;
  baseProfit: number;
  estProfit: number;
  profitDelta: number;
  unitProfit: number | null;
  unitMarginPct: number | null;
}

export interface PricingProjectionSummary {
  rows: PricingProjectionRow[];
  totalOffered: number;
  totalBaseSold: number;
  totalEstSold: number;
  totalFillPct: number;
  unitsDiff: number;
  unitsDiffPct: number;
  totalBaseRevenue: number;
  totalEstRevenue: number;
  revDiff: number;
  totalRunCost: number;
  totalBaseProfit: number;
  totalEstProfit: number;
  profitDiff: number;
  estMarginPct: number;
  hasUnitCosts: boolean;
  /** Average newAsk / marketUnitPrice across outputs. */
  avgPriceRatio: number;
}

function marketTagFromRatio(ratio: number): PricingMarketTag {
  if (ratio >= 1.03) return "Tight";
  if (ratio <= 0.94) return "Glut";
  return "Balanced";
}

function defaultRivalBuckets(marketUnitPrice: number, offeredUnits: number): RivalOfferBucket[] {
  const pool = Math.max(offeredUnits * 8, 100);
  return [
    { unitPrice: marketUnitPrice * 0.97, units: pool * 0.1, factor: 1 },
    { unitPrice: marketUnitPrice, units: pool * 0.75, factor: 1 },
    { unitPrice: marketUnitPrice * 1.04, units: pool * 0.15, factor: 1 },
  ];
}

function projectOutputSoldUnits(
  row: PricingProjectionOutputInput,
  newAsk: number,
  demandRatio: number
): number {
  const offered = Math.max(0, row.offeredUnits);
  if (!(offered > 0) || !(newAsk > 0) || !(row.marketUnitPrice > 0)) return 0;

  const rivals =
    row.rivals && row.rivals.length > 0
      ? row.rivals.filter((r) => r.units > 0 && r.unitPrice > 0)
      : defaultRivalBuckets(row.marketUnitPrice, offered);
  const sellerFactor =
    typeof row.sellerFactor === "number" &&
    Number.isFinite(row.sellerFactor) &&
    row.sellerFactor > 0
      ? row.sellerFactor
      : 1;

  const groups: PreferenceGroup[] = [
    { unitPrice: newAsk, remaining: offered, factor: sellerFactor },
    ...rivals.map((r) => ({
      unitPrice: r.unitPrice,
      remaining: r.units,
      factor: r.factor ?? 1,
    })),
  ];

  const totalSupply = groups.reduce((s, g) => s + g.remaining, 0);
  const baseDemand = totalSupply * Math.max(0.05, demandRatio);
  const baseBudget = baseDemand * row.marketUnitPrice;
  const elasticity = Math.max(0.35, demandElasticity(row.commodity).price || 0.6);
  const priceRatio = newAsk / row.marketUnitPrice;

  let effectiveDemand = baseDemand;
  if (priceRatio > 1.001) {
    const elasticCut = Math.pow(1 / priceRatio, elasticity);
    const cheaperRivalSupply = rivals
      .filter((r) => r.unitPrice <= row.marketUnitPrice * 1.02)
      .reduce((s, r) => s + r.units, 0);
    const residual = Math.max(0, baseDemand - cheaperRivalSupply);
    effectiveDemand = Math.min(baseDemand, cheaperRivalSupply + residual * elasticCut);
  }

  const allocated = allocatePreferenceGroups({
    groups,
    wanted: effectiveDemand,
    budget: baseBudget,
    priceSensitivity: DEMAND_CURVE_PRICE_SENSITIVITY,
  });

  if (!allocated) return Math.min(offered, row.soldUnits);

  const spend = allocated.reduce((sum, u, i) => sum + u * groups[i].unitPrice, 0);
  let yourSold = Math.min(offered, allocated[0]);

  if (priceRatio < 0.999 && yourSold < offered) {
    const spareBudget = Math.max(0, baseBudget - spend);
    const extraElastic = yourSold * (Math.pow(1 / priceRatio, 0.35 * elasticity) - 1);
    const extraAffordable = spareBudget / newAsk;
    yourSold = Math.min(offered, yourSold + Math.min(extraElastic, extraAffordable));
  }

  if (priceRatio > 1.02) {
    yourSold *= Math.pow(1 / priceRatio, 0.65 * elasticity);
  }

  return Math.max(0, Math.min(offered, yourSold));
}

export function projectPricingPosture(input: {
  outputs: readonly PricingProjectionOutputInput[];
  pricingMode: "market" | "costPlus";
  posture: number | null;
}): PricingProjectionSummary {
  const isBaseline =
    input.pricingMode === "market" && (input.posture === null || Math.abs(input.posture) < 1e-6);
  const markup = input.posture ?? (input.pricingMode === "costPlus" ? 0.1 : 0);

  const rows: PricingProjectionRow[] = [];
  let totalOffered = 0;
  let totalBaseSold = 0;
  let totalEstSold = 0;
  let totalBaseRevenue = 0;
  let totalEstRevenue = 0;
  let totalRunCost = 0;
  let ratioSum = 0;
  let hasUnitCosts = false;

  for (const out of input.outputs) {
    if (!(out.marketUnitPrice > 0)) continue;
    const offered = Math.max(0, out.offeredUnits);
    const lastSold = Math.max(0, Math.min(offered, out.soldUnits));
    const unitCost =
      typeof out.unitCost === "number" && Number.isFinite(out.unitCost) && out.unitCost >= 0
        ? out.unitCost
        : null;
    if (unitCost != null) hasUnitCosts = true;

    const newAsk =
      input.pricingMode === "costPlus"
        ? costPlusAsk({
            unitCost: unitCost ?? undefined,
            markup,
            marketUnitPrice: out.marketUnitPrice,
            ceilingUnitPrice: Infinity,
          }).ask
        : out.marketUnitPrice * (1 + markup);

    const lastFill = offered > 0 ? lastSold / offered : 1;
    const demandRatio =
      typeof out.bookDemandRatio === "number" &&
      Number.isFinite(out.bookDemandRatio) &&
      out.bookDemandRatio > 0
        ? out.bookDemandRatio
        : lastFill >= 0.995
          ? 1.02
          : Math.max(0.25, lastFill);

    const estSold = isBaseline ? lastSold : projectOutputSoldUnits(out, newAsk, demandRatio);
    const fillPct = offered > 0 ? (estSold / offered) * 100 : 0;
    const unitDelta = estSold - lastSold;
    const unitDeltaPct = lastSold > 0 ? (unitDelta / lastSold) * 100 : 0;

    const lastPrice =
      typeof out.paidUnitPrice === "number" && out.paidUnitPrice > 0
        ? out.paidUnitPrice
        : out.marketUnitPrice;
    const baseRevenue = lastPrice * lastSold;
    const estRevenue = newAsk * estSold;
    const revDelta = estRevenue - baseRevenue;
    const runCost = unitCost != null ? unitCost * offered : 0;
    const baseProfit = baseRevenue - runCost;
    const estProfit = estRevenue - runCost;
    const profitDelta = estProfit - baseProfit;
    const unitProfit = unitCost != null ? newAsk - unitCost : null;
    const unitMarginPct = unitProfit != null && newAsk > 0 ? (unitProfit / newAsk) * 100 : null;
    const vsMarketPct = ((newAsk - out.marketUnitPrice) / out.marketUnitPrice) * 100;

    totalOffered += offered;
    totalBaseSold += lastSold;
    totalEstSold += estSold;
    totalBaseRevenue += baseRevenue;
    totalEstRevenue += estRevenue;
    totalRunCost += runCost;
    ratioSum += newAsk / out.marketUnitPrice;

    rows.push({
      commodity: out.commodity,
      label: out.label,
      marketTag: marketTagFromRatio(demandRatio),
      marketUnitPrice: out.marketUnitPrice,
      unitCost,
      newAsk,
      vsMarketPct,
      offeredUnits: offered,
      lastSoldUnits: lastSold,
      estSoldUnits: estSold,
      fillPct,
      unitDelta,
      unitDeltaPct,
      baseRevenue,
      estRevenue,
      revDelta,
      runCost,
      baseProfit,
      estProfit,
      profitDelta,
      unitProfit,
      unitMarginPct,
    });
  }

  const totalFillPct = totalOffered > 0 ? (totalEstSold / totalOffered) * 100 : 0;
  const unitsDiff = totalEstSold - totalBaseSold;
  const unitsDiffPct = totalBaseSold > 0 ? (unitsDiff / totalBaseSold) * 100 : 0;
  const revDiff = totalEstRevenue - totalBaseRevenue;
  const totalBaseProfit = totalBaseRevenue - totalRunCost;
  const totalEstProfit = totalEstRevenue - totalRunCost;
  const profitDiff = totalEstProfit - totalBaseProfit;
  const estMarginPct = totalEstRevenue > 0 ? (totalEstProfit / totalEstRevenue) * 100 : 0;
  const avgPriceRatio = rows.length > 0 ? ratioSum / rows.length : 1;

  return {
    rows,
    totalOffered,
    totalBaseSold,
    totalEstSold,
    totalFillPct,
    unitsDiff,
    unitsDiffPct,
    totalBaseRevenue,
    totalEstRevenue,
    revDiff,
    totalRunCost,
    totalBaseProfit,
    totalEstProfit,
    profitDiff,
    estMarginPct,
    hasUnitCosts,
    avgPriceRatio,
  };
}
