/**
 * Retail site configuration and persisted shelf state for stock-holding stores.
 * Resolves defaults for format, assortment, automatic pricing, and auto stock
 * cover so the turn engine, API routes, and CEO Office share one definition.
 */
import { clampMarkup, FEATURED_SHARE_DEFAULT, type PricingMode } from "./pricing";
import { strategyRules } from "./strategies";
import {
  STORE_GOODS,
  type GoodMap,
  type LossLeader,
  type PricingBasis,
  type RetailStrategyId,
  type ShelfLine,
  type StateMemory,
  type StoreGood,
  type StorePricing,
} from "./types";
import type { StoreTurnLedger } from "./stockLedger";

export interface RetailSectorConfig {
  /** Goods this store carries. Absent defaults by format. */
  range?: StoreGood[];
  /** Pricing desk mode: "auto" (default), "volume_leader", or "manual". */
  pricingMode?: PricingMode;
  basis?: PricingBasis;
  blanketMarkup?: number;
  overrides?: GoodMap<number>;
  lossLeader?: LossLeader | null;
  /** True (default) uses strategy defaults with automatic perishable food cap. */
  autoInventory?: boolean;
  targetCoverTurns?: number;
  targetCoverByGood?: GoodMap<number>;
  opportunisticBuying?: boolean;
}

export interface RetailSectorStockState {
  worldEpoch: string;
  turn: number;
  shelves: GoodMap<ShelfLine>;
  expectedSales: GoodMap<number>;
  referenceWholesale: GoodMap<number>;
  lastOrder: GoodMap<number>;
  memory: Record<string, StateMemory>;
  lastLedger?: StoreTurnLedger;
  lastResolvedPricing?: StorePricing;
}

export interface ResolvedRetailSectorConfig {
  strategyId: RetailStrategyId;
  range: StoreGood[];
  pricingMode: PricingMode;
  basis: PricingBasis;
  blanketMarkup: number;
  overrides: GoodMap<number>;
  lossLeader?: LossLeader;
  autoInventory: boolean;
  targetCoverTurns?: number;
  targetCoverByGood?: GoodMap<number>;
  opportunisticBuying: boolean;
}

const STRATEGY_IDS: ReadonlySet<string> = new Set<RetailStrategyId>([
  "brick_mortar",
  "standard",
  "ecommerce",
  "ecommerce_fulfillment",
]);

export function normalizeRetailStrategyId(strategyId: string | null | undefined): RetailStrategyId {
  return strategyId && STRATEGY_IDS.has(strategyId) ? (strategyId as RetailStrategyId) : "standard";
}

/** Default goods carried when a retail sector has not chosen a custom assortment yet. */
export function defaultRetailRange(strategyId: RetailStrategyId): StoreGood[] {
  return strategyId === "ecommerce" || strategyId === "ecommerce_fulfillment"
    ? ["consumer_goods", "electronics"]
    : [...STORE_GOODS];
}

/** True only for consumer goods routed through retail stores; B2B/industrial/service goods trade direct with zero retail penalty. */
export function isRetailRoutedCommodity(commodity: string): commodity is StoreGood {
  return (STORE_GOODS as readonly string[]).includes(commodity);
}

export interface RetailSitePreset {
  id: "specialist_grocer" | "discount_chain" | "one_stop_superstore" | "national_ecommerce";
  label: string;
  tagline: string;
  recommendedFormat: RetailStrategyId;
  config: RetailSectorConfig;
}

/** Playbook presets surfaced in the Retail CEO Office so players see proven models before customizing. */
export const RETAIL_SITE_PRESETS: readonly RetailSitePreset[] = [
  {
    id: "specialist_grocer",
    label: "Specialist Grocer",
    tagline: "Food only, high specialist margin, lower spoilage, niche customer base.",
    recommendedFormat: "brick_mortar",
    config: {
      range: ["food"],
      pricingMode: "auto",
      autoInventory: true,
    },
  },
  {
    id: "discount_chain",
    label: "Discount Food Chain",
    tagline: "Lean local food (+18% markup). Expand across states and sign farm contracts.",
    recommendedFormat: "brick_mortar",
    config: {
      range: ["food"],
      pricingMode: "manual",
      basis: "average_cost",
      blanketMarkup: 0.18,
      overrides: {},
      lossLeader: null,
      autoInventory: true,
    },
  },
  {
    id: "one_stop_superstore",
    label: "One-Stop Superstore",
    tagline: "All 3 consumer goods with automatic food loss leader to pull basket volume.",
    recommendedFormat: "standard",
    config: {
      range: ["food", "consumer_goods", "electronics"],
      pricingMode: "volume_leader",
      autoInventory: true,
    },
  },
  {
    id: "national_ecommerce",
    label: "National E-Commerce",
    tagline:
      "Consumer goods and electronics country-wide. Heavy freight; pair with supply contracts.",
    recommendedFormat: "ecommerce_fulfillment",
    config: {
      range: ["consumer_goods", "electronics"],
      pricingMode: "auto",
      basis: "replacement_cost",
      autoInventory: true,
    },
  },
];

export function resolveRetailSectorConfig(
  rawStrategyId: string | null | undefined,
  config?: RetailSectorConfig | null
): ResolvedRetailSectorConfig {
  const strategyId = normalizeRetailStrategyId(rawStrategyId);
  const rules = strategyRules(strategyId);
  const validRange = config?.range?.filter((g): g is StoreGood => STORE_GOODS.includes(g)) ?? [];
  const range = validRange.length > 0 ? [...new Set(validRange)] : defaultRetailRange(strategyId);

  const rawMode = config?.pricingMode ?? "auto";
  const pricingMode: PricingMode =
    rawMode === "volume_leader" && range.length < 2 ? "auto" : rawMode;
  const basis: PricingBasis = config?.basis ?? rules.defaultPricing.basis;
  const blanketMarkup =
    typeof config?.blanketMarkup === "number" && Number.isFinite(config.blanketMarkup)
      ? clampMarkup(config.blanketMarkup)
      : rules.defaultPricing.blanketMarkup;

  const overrides: GoodMap<number> = {};
  if (config?.overrides) {
    for (const g of range) {
      const v = config.overrides[g];
      if (typeof v === "number" && Number.isFinite(v)) overrides[g] = clampMarkup(v);
    }
  }

  let lossLeader: LossLeader | undefined;
  if (config?.lossLeader && range.includes(config.lossLeader.good)) {
    lossLeader = {
      good: config.lossLeader.good,
      markup: clampMarkup(config.lossLeader.markup),
      featuredShare:
        typeof config.lossLeader.featuredShare === "number" &&
        Number.isFinite(config.lossLeader.featuredShare)
          ? Math.min(0.25, Math.max(0.005, config.lossLeader.featuredShare))
          : FEATURED_SHARE_DEFAULT,
    };
  }

  const autoInventory = config?.autoInventory !== false;
  const targetCoverTurns =
    !autoInventory &&
    typeof config?.targetCoverTurns === "number" &&
    Number.isFinite(config.targetCoverTurns) &&
    config.targetCoverTurns > 0
      ? Math.min(rules.shelfTurns, Math.max(1, config.targetCoverTurns))
      : undefined;

  let targetCoverByGood: GoodMap<number> | undefined;
  if (!autoInventory && config?.targetCoverByGood) {
    const map: GoodMap<number> = {};
    let any = false;
    for (const g of range) {
      const c = config.targetCoverByGood[g];
      if (typeof c === "number" && Number.isFinite(c) && c > 0) {
        map[g] = Math.min(rules.shelfTurns, Math.max(1, c));
        any = true;
      }
    }
    if (any) targetCoverByGood = map;
  }

  const opportunisticBuying = autoInventory
    ? rules.reach === "country"
    : config?.opportunisticBuying === true;

  return {
    strategyId,
    range,
    pricingMode,
    basis,
    blanketMarkup,
    overrides,
    lossLeader,
    autoInventory,
    targetCoverTurns,
    targetCoverByGood,
    opportunisticBuying,
  };
}
