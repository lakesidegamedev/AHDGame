/**
 * Shelf prices: a cost basis, the store's markup for the good, and a markdown
 * once stock outgrows what the store expects to sell.
 */
import { markdownFactor, stockCover } from "@/lib/market/producerMarket/stockCoverRules";
import type { GoodMap, PricingBasis, ShelfLine, StoreGood, StorePricing } from "./types";

/** Deepest loss leader allowed: half the cost basis. */
export const LOSS_LEADER_FLOOR = -0.5;
export const MARKUP_CEILING = 3;
/** Markdown starts once cover passes this multiple of the store's target. */
export const MARKDOWN_COVER_MULTIPLE = 1.5;

export function clampMarkup(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MARKUP_CEILING, Math.max(LOSS_LEADER_FLOOR, value));
}

export function markupFor(pricing: StorePricing, good: StoreGood): number {
  const override = pricing.overrides?.[good];
  return clampMarkup(typeof override === "number" ? override : pricing.blanketMarkup);
}

/** Share of a good's sales the featured items may take; past this it is a price cut, not a promotion. */
export const FEATURED_SHARE_MAX = 0.25;
/** Featured share needed for full headline visibility; smaller promos draw much less notice. */
export const FEATURED_SHARE_REF = 0.1;
export const FEATURED_SHARE_DEFAULT = 0.08;

function featuredShare(pricing: StorePricing, good: StoreGood): number {
  const leader = pricing.lossLeader;
  if (!leader || leader.good !== good) return 0;
  const share = Number.isFinite(leader.featuredShare) ? leader.featuredShare : 0;
  return Math.min(FEATURED_SHARE_MAX, Math.max(0, share));
}

/** Smooth S-curve in [0, 1] with zero slope at 0 so tiny bait promos earn almost no traffic. */
export function headlineProminence(share: number): number {
  if (!(share > 0) || !Number.isFinite(share)) return 0;
  const t = Math.min(1, share / FEATURED_SHARE_REF);
  return t * t * (3 - 2 * t);
}

/** What households pay on average for the good: featured items at the leader markup, the rest at the usual one. */
export function averageMarkup(pricing: StorePricing, good: StoreGood): number {
  const share = featuredShare(pricing, good);
  const usual = markupFor(pricing, good);
  if (!(share > 0) || !pricing.lossLeader) return usual;
  return (1 - share) * usual + share * clampMarkup(pricing.lossLeader.markup);
}

/** The price shoppers notice: blends toward the featured price in proportion to its prominence. */
export function headlineMarkup(pricing: StorePricing, good: StoreGood): number {
  const share = featuredShare(pricing, good);
  const usual = markupFor(pricing, good);
  if (!(share > 0) || !pricing.lossLeader) return usual;
  const promo = clampMarkup(pricing.lossLeader.markup);
  return usual + headlineProminence(share) * (promo - usual);
}

export function isLossLeader(pricing: StorePricing, good: StoreGood): boolean {
  return headlineMarkup(pricing, good) < 0;
}

/** Average cost needs stock to average over; an empty shelf prices off today's wholesale. */
export function costBasis(
  line: ShelfLine | undefined,
  wholesale: number,
  basis: PricingBasis
): number {
  if (basis === "replacement_cost" || !line || !(line.units > 0)) return wholesale;
  return line.averageCost;
}

/** Largest change the NPP makes to its markup in one turn. */
export const NPP_MARKUP_STEP = 0.02;

/**
 * Logit best response: the markup that maximises markup times share, given
 * the store's current share of the households it serves.
 */
export function bestResponseMarkup(share: number, elasticity: number): number {
  const s = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
  const denominator = elasticity * (1 - s) - 1;
  return denominator > 0 ? clampMarkup(1 / denominator) : MARKUP_CEILING;
}

/** Steady-state optimal markup over wholesale, capped by the direct-buying break-even ceiling. */
export function optimalRetailMarkup(input: {
  share: number;
  elasticity: number;
  friction: number;
  /** Running cost of reselling one more unit, as a share of wholesale price. */
  variableCostRatio: number;
}): number {
  const ceiling = input.friction / Math.max(1e-9, 1 - input.friction);
  const overMarginalCost = bestResponseMarkup(input.share, input.elasticity);
  const overWholesale = (1 + Math.max(0, input.variableCostRatio)) * (1 + overMarginalCost) - 1;
  return clampMarkup(Math.max(0, Math.min(ceiling, overWholesale)));
}

export type PricingMode = "auto" | "volume_leader" | "manual";

const roundHalfPct = (n: number) => Math.round(n * 200) / 200;

/**
 * Automatic pricing recommendation for CEO Office modes ("auto" and "volume_leader").
 * Picks format-appropriate cost basis and per-good optimal markups, plus a featured
 * loss leader on the anchor category when running the Volume & Loss Leader preset.
 */
export function recommendedRetailPricing(input: {
  mode: Exclude<PricingMode, "manual">;
  range: readonly StoreGood[];
  reach: "state" | "country";
  shareByGood: Readonly<GoodMap<number>>;
  elasticity: number;
  friction: Readonly<Record<StoreGood, number>>;
  variableCostRatioByGood: Readonly<GoodMap<number>>;
}): StorePricing {
  const basis: PricingBasis = input.reach === "country" ? "replacement_cost" : "average_cost";
  const range = input.range.length > 0 ? input.range : (["food"] as const);
  const optimalByGood: GoodMap<number> = {};
  let sum = 0;
  for (const g of range) {
    const m = optimalRetailMarkup({
      share: input.shareByGood[g] ?? 0.25,
      elasticity: input.elasticity,
      friction: input.friction[g],
      variableCostRatio: input.variableCostRatioByGood[g] ?? 0,
    });
    optimalByGood[g] = roundHalfPct(m);
    sum += optimalByGood[g]!;
  }
  const avg = roundHalfPct(sum / range.length);

  if (input.mode === "volume_leader" && range.length >= 2) {
    const leaderGood: StoreGood = range.includes("food") ? "food" : range[0];
    const overrides: GoodMap<number> = {};
    for (const g of range) {
      const ceiling = input.friction[g] / Math.max(1e-9, 1 - input.friction[g]);
      const base = optimalByGood[g] ?? avg;
      overrides[g] =
        g === leaderGood
          ? roundHalfPct(clampMarkup(Math.max(0.06, base - 0.03)))
          : roundHalfPct(clampMarkup(Math.min(ceiling, base + 0.02)));
    }
    return {
      basis,
      blanketMarkup: overrides[leaderGood] ?? avg,
      overrides,
      lossLeader: {
        good: leaderGood,
        markup: -0.22,
        featuredShare: FEATURED_SHARE_DEFAULT,
      },
    };
  }

  return {
    basis,
    blanketMarkup: avg,
    overrides: optimalByGood,
  };
}

/** Steps toward the best response, never past what buying direct would cost households. */
export function nppMarkup(input: {
  previous: number;
  share: number;
  elasticity: number;
  friction: number;
  /** Running cost of reselling one more unit, as a share of its wholesale price. */
  variableCostRatio: number;
}): number {
  const target = optimalRetailMarkup(input);
  const step = Math.max(-NPP_MARKUP_STEP, Math.min(NPP_MARKUP_STEP, target - input.previous));
  return clampMarkup(Math.max(0, input.previous + step));
}

export function shelfPrice(input: {
  line: ShelfLine | undefined;
  wholesale: number;
  pricing: StorePricing;
  good: StoreGood;
  targetCoverTurns: number;
  expectedSales: number;
}): { price: number; headline: number } {
  const basis = costBasis(input.line, input.wholesale, input.pricing.basis);
  const factor = markdown(input);
  return {
    price: basis * (1 + averageMarkup(input.pricing, input.good)) * factor,
    headline: basis * (1 + headlineMarkup(input.pricing, input.good)) * factor,
  };
}

function markdown(input: {
  line: ShelfLine | undefined;
  targetCoverTurns: number;
  expectedSales: number;
}): number {
  // With no sales history the cover is unknowable, so nothing is marked down yet.
  if (!(input.expectedSales > 0) || !input.line) return 1;
  const cover = stockCover(input.line.units, input.expectedSales);
  return markdownFactor(cover, { coverTurns: input.targetCoverTurns * MARKDOWN_COVER_MULTIPLE });
}
