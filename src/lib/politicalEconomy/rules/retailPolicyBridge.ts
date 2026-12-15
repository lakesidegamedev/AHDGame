/**
 * Pure political-economy bridges for Retail V2:
 * - Enacted antitrust/competition law -> conglomerate scope surcharge policy
 * - Regional `order.safety` -> retail theft/shrinkage loss per turn
 * - Regional infrastructure & public capital -> retail logistics capacity multiplier
 * - Shelf sales, prices & channel ledgers -> per-state consumer affordability & stockout telemetry
 */

import type { HouseholdChannelLedgerRow } from "@/lib/stores/rules/stock/channelLedger";
import type { ShelfSale } from "@/lib/stores/rules/stock/choice";
import type { ShelfPriceRow } from "@/lib/stores/rules/stock/turn";

export interface ConglomerateScopePolicy {
  specialistDiscount: number;
  freeDistinctSectors: number;
  surchargePerSector: number;
  maxSurcharge: number;
}

export interface RetailAffordabilityStateSummary {
  stateId: string;
  /** Budget-weighted shelf price / wholesale ratio (1.0 = at wholesale, 1.25 = +25% markup+tax). */
  weightedPriceRatio: number;
  /** Fraction of wanted shelf units that could not be fulfilled due to stockouts (0..1). */
  stockoutRate: number;
  /** Fraction of household retail budget trapped unspent in friction/shortages (0..1). */
  shortageKeptShare: number;
  /** Total checkout sales/VAT + excise tax collected in this state this turn. */
  taxCollected: number;
  /** Total pre-tax store + direct household spend in this state this turn. */
  retailSpend: number;
  /** Derived cost-of-living index contribution anchored at 100 (= reference markup 1.20x). */
  retailCostOfLivingIndex: number;
}

const REFERENCE_SHELF_PRICE_RATIO = 1.2;

/**
 * Translates competition law level (0=laissez-faire..4=strict antitrust) and
 * political board competition score (0..100) into Retail V2 conglomerate scope parameters.
 */
export function resolveCompetitionScopePolicy(
  antitrustLawLevel: number,
  competitionScore = 50
): ConglomerateScopePolicy {
  const level = Number.isFinite(antitrustLawLevel)
    ? Math.max(0, Math.min(4, antitrustLawLevel))
    : 2;
  const score = Number.isFinite(competitionScore)
    ? Math.max(0, Math.min(100, competitionScore))
    : 50;
  // Blend statutory antitrust rigor (70%) with institutional enforcement quality (30%).
  const enforcement = (level / 4) * 0.7 + (score / 100) * 0.3;
  // Level 0 (deregulated): 4 free sectors, 0.015/sector, max 0.15.
  // Level 2 (baseline): 2 free sectors, 0.045/sector, max 0.45 (matches existing default).
  // Level 4 (strict antitrust): 1 free sector, 0.08/sector, max 0.65.
  const freeDistinctSectors = level <= 0 ? 4 : level === 1 ? 3 : level <= 3 ? 2 : 1;
  const surchargePerSector = Math.round((0.015 + enforcement * 0.065) * 1000) / 1000;
  const maxSurcharge = Math.round((0.15 + enforcement * 0.5) * 100) / 100;
  const specialistDiscount = -Math.round((0.06 + enforcement * 0.12) * 100) / 100;
  return {
    specialistDiscount,
    freeDistinctSectors,
    surchargePerSector,
    maxSurcharge,
  };
}

/**
 * Translates regional public safety score (0..100) into additive retail theft/shrinkage
 * per turn. Safe regions (>= 70) suffer 0% extra shrinkage; unsafe regions (10) lose up to 4%/turn.
 */
export function computeRetailShrinkageRate(safetyScore: number | undefined): number {
  if (typeof safetyScore !== "number" || !Number.isFinite(safetyScore)) return 0;
  const clamped = Math.max(0, Math.min(100, safetyScore));
  if (clamped >= 70) return 0;
  return Math.round(((70 - clamped) / 70) * 0.045 * 10_000) / 10_000;
}

/**
 * Translates regional infrastructure condition (0..100) and public investment effort (0..1)
 * into a logistics capacity multiplier in [0.65, 1.25] for Retail V2 freight clearing.
 */
export function computeInfrastructureLogisticsMultiplier(
  infrastructureScore: number | undefined,
  publicCapitalEffort = 0.5
): number {
  const infra =
    typeof infrastructureScore === "number" && Number.isFinite(infrastructureScore)
      ? Math.max(0, Math.min(100, infrastructureScore))
      : 50;
  const effort = Number.isFinite(publicCapitalEffort)
    ? Math.max(0, Math.min(1, publicCapitalEffort))
    : 0.5;
  const raw = 0.65 + (infra / 100) * 0.45 + effort * 0.15;
  return Math.round(Math.max(0.65, Math.min(1.25, raw)) * 1000) / 1000;
}

/**
 * Aggregates Retail V2 shelf sales, checkout prices, and channel ledgers into
 * per-state consumer affordability, stockout, and tax-collection telemetry.
 */
export function computeRetailAffordabilityTelemetry(input: {
  sales: readonly ShelfSale[];
  prices: readonly ShelfPriceRow[];
  channels: readonly HouseholdChannelLedgerRow[];
  wholesaleByGood: Readonly<Record<string, number>>;
}): Record<string, RetailAffordabilityStateSummary> {
  const stateIds = new Set<string>();
  for (const s of input.sales) stateIds.add(s.stateId);
  for (const c of input.channels) stateIds.add(c.stateId);

  const wantedByState = new Map<string, number>();
  const soldByState = new Map<string, number>();
  const weightedRatioNum = new Map<string, number>();
  const weightedRatioDen = new Map<string, number>();
  const taxByState = new Map<string, number>();
  const spendByState = new Map<string, number>();

  for (const sale of input.sales) {
    wantedByState.set(
      sale.stateId,
      (wantedByState.get(sale.stateId) ?? 0) + Math.max(0, sale.wantedUnits)
    );
    soldByState.set(sale.stateId, (soldByState.get(sale.stateId) ?? 0) + Math.max(0, sale.units));
    const wholesale = input.wholesaleByGood[sale.good] ?? 1;
    const checkoutPrice =
      sale.units > 0 ? (sale.revenue + (sale.taxCollected ?? 0)) / sale.units : wholesale;
    const ratio = wholesale > 0 ? checkoutPrice / wholesale : 1;
    const weight = Math.max(0, sale.revenue + (sale.taxCollected ?? 0));
    weightedRatioNum.set(sale.stateId, (weightedRatioNum.get(sale.stateId) ?? 0) + ratio * weight);
    weightedRatioDen.set(sale.stateId, (weightedRatioDen.get(sale.stateId) ?? 0) + weight);
    taxByState.set(sale.stateId, (taxByState.get(sale.stateId) ?? 0) + (sale.taxCollected ?? 0));
    spendByState.set(sale.stateId, (spendByState.get(sale.stateId) ?? 0) + sale.revenue);
  }

  const budgetByState = new Map<string, number>();
  const shortageByState = new Map<string, number>();
  for (const row of input.channels) {
    budgetByState.set(row.stateId, (budgetByState.get(row.stateId) ?? 0) + Math.max(0, row.budget));
    shortageByState.set(
      row.stateId,
      (shortageByState.get(row.stateId) ?? 0) + Math.max(0, row.shortageKept + row.frictionKept)
    );
    if (!spendByState.has(row.stateId)) {
      spendByState.set(row.stateId, row.storeSpend + row.legacyStoreSpend + row.directSpend);
    }
    if (!taxByState.has(row.stateId) && (row.taxPaid ?? 0) > 0) {
      taxByState.set(row.stateId, row.taxPaid ?? 0);
    }
  }

  // Fallback price ratio from quoted shelf rows when sales were zero (total stockout).
  let fallbackSum = 0;
  let fallbackCount = 0;
  for (const row of input.prices) {
    const wholesale = input.wholesaleByGood[row.good] ?? 1;
    if (wholesale > 0 && Number.isFinite(row.price) && row.price > 0) {
      fallbackSum += row.price / wholesale;
      fallbackCount += 1;
    }
  }
  const countryFallbackRatio =
    fallbackCount > 0 ? fallbackSum / fallbackCount : REFERENCE_SHELF_PRICE_RATIO;

  const out: Record<string, RetailAffordabilityStateSummary> = {};
  for (const stateId of stateIds) {
    const wanted = wantedByState.get(stateId) ?? 0;
    const sold = soldByState.get(stateId) ?? 0;
    const budget = budgetByState.get(stateId) ?? 0;
    const shortageKept = shortageByState.get(stateId) ?? 0;
    const den = weightedRatioDen.get(stateId) ?? 0;
    const weightedPriceRatio =
      den > 0 ? (weightedRatioNum.get(stateId) ?? 0) / den : countryFallbackRatio;
    const stockoutRate =
      wanted > 0
        ? Math.max(0, Math.min(1, 1 - sold / wanted))
        : budget > 0
          ? Math.max(0, Math.min(1, shortageKept / budget))
          : 0;
    const shortageKeptShare = budget > 0 ? Math.max(0, Math.min(1, shortageKept / budget)) : 0;
    // Anchor 100 at reference 1.20x ratio; add scarcity premium for stockouts.
    const priceComponent = (weightedPriceRatio / REFERENCE_SHELF_PRICE_RATIO) * 100;
    const scarcityPremium = stockoutRate * 25;
    const retailCostOfLivingIndex =
      Math.round(Math.max(60, Math.min(220, priceComponent + scarcityPremium)) * 100) / 100;

    out[stateId] = {
      stateId,
      weightedPriceRatio: Math.round(weightedPriceRatio * 1000) / 1000,
      stockoutRate: Math.round(stockoutRate * 10_000) / 10_000,
      shortageKeptShare: Math.round(shortageKeptShare * 10_000) / 10_000,
      taxCollected: Math.round((taxByState.get(stateId) ?? 0) * 100) / 100,
      retailSpend: Math.round((spendByState.get(stateId) ?? 0) * 100) / 100,
      retailCostOfLivingIndex,
    };
  }
  return out;
}
