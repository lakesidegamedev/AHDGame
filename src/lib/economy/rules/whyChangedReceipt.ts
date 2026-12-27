/**
 * "5-Second Receipt" builders: plain-English Top-3 causal attribution for
 * corporate sectors and national macro metrics (zero economics jargon).
 */

import type { AutoPricingStance } from "@/lib/market/costPlusPricing/autoPricingStance";
import { AUTO_PRICING_STANCE_SPECS } from "@/lib/market/costPlusPricing/autoPricingStance";
import { assessMonopolyEconomics } from "@/lib/corporations/rules/monopolyEconomics";

export type ReceiptTone = "positive" | "negative" | "neutral";

export interface WhyChangedDriver {
  label: string;
  detail: string;
  tone: ReceiptTone;
  /** Relative sorting weight so the 3 biggest drivers always surface first. */
  weight: number;
}

export type CreditRiskLevel = "healthy" | "stretched" | "takeover_risk";

export interface WhyChangedReceipt {
  title: string;
  headline: string;
  badge?: {
    label: string;
    tone: ReceiptTone;
  };
  drivers: readonly WhyChangedDriver[];
}

export interface SectorReceiptInput {
  /** Fraction of offered units sold last turn in [0, 1], or null if unknown. */
  soldFraction?: number | null;
  /** Operating profit (or null if unknown). */
  operatingProfit?: number | null;
  /** Manual posture (e.g. -0.1, 0.15) or null when on Auto. */
  pricingPosture?: number | null;
  /** Active auto-pricing stance when pricingPosture is null. */
  autoPricingStance?: AutoPricingStance | null;
  /** Pricing mode ("market" | "costPlus"). */
  pricingMode?: "market" | "costPlus";
  /** True when plant is deliberately stockpiling output. */
  runFullToStockpile?: boolean;
  /** Optional debt-to-equity or debt-to-assets stress ratio (>1.5 stretched, >3 takeover risk). */
  leverageRatio?: number | null;
  /** Optional monopoly status label from assessMonopolyEconomics. */
  monopolySummary?: string | null;
  /** Optional commodity + market share to auto-assess monopoly economics. */
  primaryCommodity?: string | null;
  marketShare?: number | null;
  /** Optional local market supply/demand balance so "sold out" warns during a local glut. */
  marketSupply?: number | null;
  marketDemand?: number | null;
  marketScopeLabel?: string | null;
}

function fmtCompactUnits(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(Math.round(value));
}

export function classifyCreditRisk(leverageRatio: number | null | undefined): CreditRiskLevel {
  if (typeof leverageRatio !== "number" || !Number.isFinite(leverageRatio) || leverageRatio <= 1.5)
    return "healthy";
  if (leverageRatio >= 3.0) return "takeover_risk";
  return "stretched";
}

export function buildSectorWhyChangedReceipt(input: SectorReceiptInput): WhyChangedReceipt {
  const drivers: WhyChangedDriver[] = [];

  // 1. Sell-through / demand driver
  if (typeof input.soldFraction === "number" && Number.isFinite(input.soldFraction)) {
    const pct = Math.round(input.soldFraction * 100);
    if (pct >= 98) {
      const supply = input.marketSupply;
      const demand = input.marketDemand;
      const hasBalance =
        typeof supply === "number" &&
        Number.isFinite(supply) &&
        supply > 0 &&
        typeof demand === "number" &&
        Number.isFinite(demand) &&
        demand > 0;
      const ratio = hasBalance ? supply / demand : 0;
      if (hasBalance && ratio > 1.05) {
        const excessPct = Math.round((ratio - 1) * 100);
        const scope = input.marketScopeLabel ?? "local";
        drivers.push({
          label: "Sold out in oversupplied market",
          detail: `${pct}% of your output sold, but the ${scope} market is ${excessPct}% oversupplied (${fmtCompactUnits(supply)} vs ${fmtCompactUnits(demand)}). Treat this as a price or share signal, not unmet market demand.`,
          tone: ratio >= 1.2 ? "negative" : "neutral",
          weight: 98,
        });
      } else {
        drivers.push({
          label: "Sold out",
          detail: `${pct}% of output sold. Strong demand gives you room to raise prices or expand.`,
          tone: "positive",
          weight: 95,
        });
      }
    } else if (pct >= 75) {
      drivers.push({
        label: "Healthy sales",
        detail: `${pct}% of output sold last turn, with a steady balance between price and volume.`,
        tone: "neutral",
        weight: 60,
      });
    } else {
      drivers.push({
        label: "Unsold inventory",
        detail: `Only ${pct}% sold last turn. Rivals are cheaper or the market is oversupplied.`,
        tone: "negative",
        weight: 100,
      });
    }
  }

  // 2. Profit / margin driver
  if (typeof input.operatingProfit === "number" && Number.isFinite(input.operatingProfit)) {
    if (input.operatingProfit < 0) {
      drivers.push({
        label: "Operating at a loss",
        detail:
          "Input + wage costs exceeded sales revenue. Switch to Cost-plus, lower overhead, or cut output.",
        tone: "negative",
        weight: 110,
      });
    } else if (input.operatingProfit > 0) {
      drivers.push({
        label: "Profitable run",
        detail: "Sales revenue covered all inputs, wages, and fixed site upkeep.",
        tone: "positive",
        weight: 70,
      });
    }
  }

  // 3. Pricing mode / stance driver
  if (input.pricingMode === "costPlus") {
    const pct = Math.round((input.pricingPosture ?? 0) * 100);
    drivers.push({
      label: "Cost-plus pricing active",
      detail: `Asking ${pct >= 0 ? "+" : ""}${pct}% above last run's unit cost to protect margins.`,
      tone: "neutral",
      weight: 55,
    });
  } else if (input.pricingPosture == null) {
    const stance = input.autoPricingStance ?? "balanced";
    const spec = AUTO_PRICING_STANCE_SPECS[stance];
    drivers.push({
      label: spec.label,
      detail: spec.description,
      tone: "positive",
      weight: 50,
    });
  } else {
    const pct = Math.round(input.pricingPosture * 100);
    drivers.push({
      label: `Manual price (${pct > 0 ? "+" : ""}${pct}% vs market)`,
      detail:
        pct < 0
          ? "Undercutting rivals to sell out first at thinner margin per unit."
          : pct > 0
            ? "Charging above market for higher margin per unit (risks losing volume to cheaper rivals)."
            : "Pinned to the market average price.",
      tone: "neutral",
      weight: 52,
    });
  }

  // 4. Stockpile & Monopoly context
  if (input.runFullToStockpile) {
    drivers.push({
      label: "Building strategic stockpile",
      detail: "Plant is running full out to build reserves ahead of shortages or war.",
      tone: "neutral",
      weight: 65,
    });
  }
  const resolvedMonopolySummary =
    input.monopolySummary ??
    (input.primaryCommodity &&
    typeof input.marketShare === "number" &&
    Number.isFinite(input.marketShare) &&
    input.marketShare >= 0.35
      ? assessMonopolyEconomics({
          commodity: input.primaryCommodity,
          marketShare: input.marketShare,
          priceMarkup: input.pricingPosture ?? 0,
        }).summary
      : null);
  if (resolvedMonopolySummary) {
    drivers.push({
      label: "Market power effect",
      detail: resolvedMonopolySummary,
      tone: "neutral",
      weight: 75,
    });
  }

  const top3 = drivers.sort((a, b) => b.weight - a.weight).slice(0, 3);
  const risk = classifyCreditRisk(input.leverageRatio);
  const badge =
    risk === "takeover_risk"
      ? { label: "Takeover Risk (High Debt)", tone: "negative" as const }
      : risk === "stretched"
        ? { label: "Debt Stretched", tone: "neutral" as const }
        : input.operatingProfit != null && input.operatingProfit < 0
          ? { label: "Losing Money", tone: "negative" as const }
          : { label: "Healthy", tone: "positive" as const };

  const headline =
    input.operatingProfit != null && input.operatingProfit < 0
      ? "Costs are beating sales revenue. Adjust pricing or cut overhead."
      : typeof input.soldFraction === "number" && input.soldFraction >= 0.98
        ? "Strong demand: your plant sold out last turn."
        : typeof input.soldFraction === "number" && input.soldFraction < 0.75
          ? "Leftover stock: undercut rivals or let Smart Market auto-adjust."
          : "Steady operations: top drivers from last turn.";

  return {
    title: "5-Second Receipt",
    headline,
    badge,
    drivers: top3,
  };
}

export interface NationalEconomyReceiptInput {
  gdpGrowthPct: number;
  sectorGrowthPct: number;
  potentialGrowthPct?: number | null;
  inflationPct: number;
  primeRatePct?: number | null;
  avgTariffPct?: number | null;
  tradeGrowthPct?: number | null;
}

export function buildNationalEconomyWhyChangedReceipt(
  input: NationalEconomyReceiptInput
): WhyChangedReceipt {
  const drivers: WhyChangedDriver[] = [];

  drivers.push({
    label: "Corporate output",
    detail: `Businesses grew at ${input.sectorGrowthPct >= 0 ? "+" : ""}${input.sectorGrowthPct.toFixed(1)}%/yr (65% of headline GDP).`,
    tone:
      input.sectorGrowthPct >= 1 ? "positive" : input.sectorGrowthPct < 0 ? "negative" : "neutral",
    weight: Math.abs(input.sectorGrowthPct) * 10 + 60,
  });

  if (typeof input.potentialGrowthPct === "number" && Number.isFinite(input.potentialGrowthPct)) {
    drivers.push({
      label: "Infrastructure, rates & R&D",
      detail: `Long-run capacity growth is ${input.potentialGrowthPct >= 0 ? "+" : ""}${input.potentialGrowthPct.toFixed(1)}%/yr (35% of headline GDP).`,
      tone:
        input.potentialGrowthPct >= 1.5
          ? "positive"
          : input.potentialGrowthPct < 0.5
            ? "negative"
            : "neutral",
      weight: Math.abs(input.potentialGrowthPct) * 8 + 45,
    });
  }

  if (input.inflationPct >= 5 || input.inflationPct <= 0) {
    drivers.push({
      label: input.inflationPct >= 5 ? "High inflation squeezing Cost of Living" : "Deflation risk",
      detail: `Prices moving at ${input.inflationPct.toFixed(1)}%/yr${input.primeRatePct != null ? ` (central bank rate: ${input.primeRatePct.toFixed(1)}%)` : ""}.`,
      tone: "negative",
      weight: 90,
    });
  }

  if (typeof input.avgTariffPct === "number" && input.avgTariffPct >= 10) {
    drivers.push({
      label: `Tariffs (${input.avgTariffPct.toFixed(0)}% avg)`,
      detail:
        "Higher import taxes protect domestic plants but raise consumer prices and slow trade.",
      tone: "neutral",
      weight: 70,
    });
  }

  if (typeof input.tradeGrowthPct === "number" && Number.isFinite(input.tradeGrowthPct)) {
    drivers.push({
      label: "Real trade flows",
      detail: `Imports & exports trending at ${input.tradeGrowthPct >= 0 ? "+" : ""}${input.tradeGrowthPct.toFixed(1)}%/yr.`,
      tone:
        input.tradeGrowthPct > 1 ? "positive" : input.tradeGrowthPct < -1 ? "negative" : "neutral",
      weight: Math.abs(input.tradeGrowthPct) * 6 + 40,
    });
  }

  const top3 = drivers.sort((a, b) => b.weight - a.weight).slice(0, 3);
  return {
    title: "Economy 5-Second Receipt",
    headline: `GDP is running at ${input.gdpGrowthPct >= 0 ? "+" : ""}${input.gdpGrowthPct.toFixed(1)}%/yr with ${input.inflationPct.toFixed(1)}% inflation.`,
    badge: {
      label: input.gdpGrowthPct >= 2 ? "Growing" : input.gdpGrowthPct < 0 ? "Contracting" : "Flat",
      tone: input.gdpGrowthPct >= 2 ? "positive" : input.gdpGrowthPct < 0 ? "negative" : "neutral",
    },
    drivers: top3,
  };
}
