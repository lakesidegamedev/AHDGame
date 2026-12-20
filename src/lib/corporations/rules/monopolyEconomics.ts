/**
 * Real-world monopoly economics (pure rules, no DB):
 *
 * 1. Natural monopolies (energy grids, telecom networks, freight/rail):
 *    High fixed infrastructure costs mean a single scaled provider achieves
 *    genuinely lower average unit costs (economies of scale, up to -18%).
 *
 * 2. Uncontested non-natural monopolies (>60% share):
 *    - Creeping X-inefficiency: operating overhead bloats (+2% to +12%) when
 *      uncontested, offset by active R&D investment.
 *    - Schumpeterian dynamic efficiency: supernormal profits plowed into R&D
 *      unlock up to a 1.5x innovation breakthrough multiplier.
 *    - Antitrust / political pressure: high share + above-market pricing builds
 *      visible political heat (0-100) for antitrust breakups or tariff cuts.
 */

export const NATURAL_MONOPOLY_COMMODITIES = new Set<string>([
  "energy",
  "network_services",
  "freight",
]);

export const MONOPOLY_SHARE_THRESHOLD = 0.6;
export const MARKET_LEADER_SHARE_THRESHOLD = 0.35;

export interface MonopolyAssessmentInput {
  commodity: string;
  /** Seller's share of market supply in [0, 1]. */
  marketShare: number;
  /** Posted price relative to market baseline (e.g. 0.15 = +15%). */
  priceMarkup?: number;
  /** Normalized R&D investment intensity in [0, 1] (0 = none, 1 = heavy R&D). */
  rdIntensity?: number;
  /** True when a rival is actively undercutting or contesting the lane. */
  contested?: boolean;
}

export type MonopolyTier =
  | "competitive"
  | "leader"
  | "natural_monopoly"
  | "uncontested_monopoly";

export interface MonopolyAssessment {
  tier: MonopolyTier;
  label: string;
  /** Multiplier on fixed/operating costs (<1 = scale savings, >1 = X-inefficiency bloat). */
  operatingCostMultiplier: number;
  /** Schumpeterian R&D breakthrough rate multiplier (>= 1.0). */
  rdBreakthroughMultiplier: number;
  /** Political/voter antitrust pressure in [0, 100]. */
  antitrustPressure: number;
  /** One-sentence plain-English summary for UI tooltips and receipts. */
  summary: string;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function assessMonopolyEconomics(input: MonopolyAssessmentInput): MonopolyAssessment {
  const share = clamp01(input.marketShare);
  const markup = Number.isFinite(input.priceMarkup) ? (input.priceMarkup as number) : 0;
  const rd = clamp01(input.rdIntensity ?? 0);
  const isNatural = NATURAL_MONOPOLY_COMMODITIES.has(input.commodity);

  if (isNatural && share >= MARKET_LEADER_SHARE_THRESHOLD) {
    // Economies of scale: fixed grid/rail costs drop as one provider scales up (up to -18%).
    const scaleFactor = (share - MARKET_LEADER_SHARE_THRESHOLD) / (1 - MARKET_LEADER_SHARE_THRESHOLD);
    const operatingCostMultiplier = Number((1 - 0.18 * scaleFactor).toFixed(4));
    const gougingHeat = markup > 0.05 ? Math.min(100, Math.round((markup - 0.05) * 220 * share)) : 0;
    return {
      tier: "natural_monopoly",
      label: "Natural Monopoly (Scale Savings)",
      operatingCostMultiplier,
      rdBreakthroughMultiplier: Number((1 + 0.25 * rd * share).toFixed(3)),
      antitrustPressure: gougingHeat,
      summary:
        gougingHeat >= 35
          ? `Scale cuts infrastructure cost by ${Math.round((1 - operatingCostMultiplier) * 100)}%, but high pricing is drawing public pressure for price caps.`
          : `Natural monopoly scale lowers fixed infrastructure costs by ${Math.round((1 - operatingCostMultiplier) * 100)}%.`,
    };
  }

  if (share >= MONOPOLY_SHARE_THRESHOLD) {
    const excessShare = (share - MONOPOLY_SHARE_THRESHOLD) / (1 - MONOPOLY_SHARE_THRESHOLD);
    // Uncontested monopolies suffer creeping X-inefficiency (up to +12%), offset up to 60% by R&D.
    const rawBloat = input.contested ? 0.02 * excessShare : 0.02 + 0.1 * excessShare;
    const netBloat = rawBloat * (1 - 0.6 * rd);
    const operatingCostMultiplier = Number((1 + netBloat).toFixed(4));
    // Schumpeterian dynamic efficiency: supernormal profits + R&D boost breakthroughs up to 1.5x.
    const rdBreakthroughMultiplier = Number((1 + 0.5 * rd * share).toFixed(3));
    const antitrustPressure = Math.min(
      100,
      Math.round(35 * excessShare + Math.max(0, markup) * 180 * share)
    );
    return {
      tier: "uncontested_monopoly",
      label: "Monopoly (Antitrust Watch)",
      operatingCostMultiplier,
      rdBreakthroughMultiplier,
      antitrustPressure,
      summary:
        rd >= 0.5
          ? `Dominant ${Math.round(share * 100)}% share fuels ${rdBreakthroughMultiplier.toFixed(2)}× R&D breakthroughs, with ${antitrustPressure}/100 antitrust heat.`
          : `Dominant ${Math.round(share * 100)}% share adds +${Math.round(netBloat * 100)}% bloat without competition (${antitrustPressure}/100 antitrust heat).`,
    };
  }

  if (share >= MARKET_LEADER_SHARE_THRESHOLD) {
    return {
      tier: "leader",
      label: "Market Leader",
      operatingCostMultiplier: 1,
      rdBreakthroughMultiplier: Number((1 + 0.2 * rd * share).toFixed(3)),
      antitrustPressure: Math.min(40, Math.round(Math.max(0, markup - 0.15) * 100 * share)),
      summary: `Strong ${Math.round(share * 100)}% market share with healthy competitive pressure.`,
    };
  }

  return {
    tier: "competitive",
    label: "Competitive",
    operatingCostMultiplier: 1,
    rdBreakthroughMultiplier: 1,
    antitrustPressure: 0,
    summary: "Competitive market: efficiency and smart pricing decide margins.",
  };
}
