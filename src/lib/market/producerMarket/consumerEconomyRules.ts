/**
 * Consumer-driven economy rules: households are the final customer, precursor
 * supply chains pull upstream commodities as consumer goods grow, and active
 * production plus demographic/wage growth allow indefinite expansion.
 *
 * Supersedes the narrower demandBreadthRules experiment by coupling broadened
 * consumer/government/capital baskets with real population x median-wage
 * purchasing power and non-cannibalizing precursor input chains.
 *
 * Pure: plain data in, plain data out. No DB, clock, env, or randomness.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { GovernmentDemandRow } from "@/lib/market/governmentCommodityDemand";

type Weights = Readonly<Partial<Record<CommodityType, number>>>;

/** Default turns for a gradual phase-in when a start turn is explicitly set. */
export const CONSUMER_ECONOMY_RAMP_TURNS = 48;

/**
 * Consumer economy is enabled by default for local experimentation unless
 * explicitly disabled (`stage <= 0`).
 */
export function consumerEconomyActive(stage: number | undefined): boolean {
  if (stage === undefined) return true;
  return Number.isFinite(stage) && stage >= 1;
}

/**
 * Share of the consumer-economy model active at `turn` (0..1).
 * Absent stage defaults to full-on (1); stage <= 0 disables it (0).
 * Passing a finite `startTurn` ramps smoothly over `rampTurns`.
 */
export function consumerEconomyShare(
  stage: number | undefined,
  startTurn: number | undefined,
  turn: number,
  rampTurns: number = CONSUMER_ECONOMY_RAMP_TURNS
): number {
  if (!consumerEconomyActive(stage)) return 0;
  if (typeof startTurn !== "number" || !Number.isFinite(startTurn)) return 1;
  if (!Number.isFinite(turn) || !(rampTurns > 0)) return 1;
  return Math.min(1, Math.max(0, (turn - startTurn + 1) / rampTurns));
}

/**
 * Final-customer household shopping basket (sums to 1.0).
 * Focuses on consumer goods and services: groceries, housing/rent, everyday
 * retail goods, healthcare visits, vehicles, electricity, electronics, telecoms,
 * banking, medicines, media, software, home repairs, and residential gas.
 * Pure industrial/extraction goods (iron, coal, oil, steel, freight, etc.) are
 * pulled through corporate supply chains rather than bought directly by households.
 */
export const CONSUMER_ECONOMY_BASKET: Weights = {
  food: 0.145,
  real_estate_services: 0.15,
  consumer_goods: 0.135,
  healthcare_services: 0.085,
  vehicles: 0.08,
  energy: 0.07,
  electronics: 0.065,
  network_services: 0.065,
  financial_services: 0.06,
  pharmaceuticals: 0.045,
  advertising: 0.035,
  software: 0.025,
  construction_services: 0.02,
  natural_gas: 0.02,
};

/**
 * What corporate capacity expansion buys per dollar of construction spend
 * (sums to 1.0). Pulls heavy industry and raw materials whenever corps expand.
 */
export const CAPITAL_GOODS_EXPANSION_BASKET: Weights = {
  construction_services: 0.32,
  building_materials: 0.13,
  steel: 0.11,
  electronics: 0.11,
  vehicles: 0.08,
  software: 0.06,
  timber: 0.06,
  iron: 0.04,
  freight: 0.03,
  consulting_services: 0.03,
  plastics: 0.02,
  energy: 0.01,
};

/** Share of the "other" federal budget line spent on government administration goods. */
export const ADMINISTRATION_SHARE_OF_OTHER = 0.25;

/**
 * Non-healthcare government procurement mixes (% of each budget line).
 * Healthcare spending is routed separately through consumer healthcare coverage
 * (healthcareCoverageRules.ts) so federal and state health budgets insure
 * consumers rather than double-counting lump bulk procurement.
 */
const GOVERNMENT_NON_HEALTHCARE_MIXES: ReadonlyArray<{
  category: string;
  aliases: readonly string[];
  lineShare: number;
  percent: Weights;
}> = [
  {
    category: "defense",
    aliases: ["defense"],
    lineShare: 1,
    percent: {
      ordnance: 66,
      electronics: 11,
      steel: 7,
      vehicles: 5,
      oil: 5,
      chemicals: 2,
      software: 2,
      iron: 2,
    },
  },
  {
    category: "education",
    aliases: ["education"],
    lineShare: 1,
    percent: {
      real_estate_services: 12,
      consulting_services: 11,
      electronics: 12,
      software: 9,
      advertising: 9,
      construction_services: 8,
      network_services: 8,
      energy: 6,
      building_materials: 6,
      chemicals: 6,
      timber: 5,
      freight: 4,
      food: 4,
    },
  },
  {
    category: "administration",
    aliases: ["other"],
    lineShare: ADMINISTRATION_SHARE_OF_OTHER,
    percent: {
      consulting_services: 20,
      real_estate_services: 18,
      financial_services: 10,
      electronics: 10,
      network_services: 9,
      advertising: 9,
      software: 8,
      energy: 5.5,
      freight: 4.5,
      chemicals: 3.5,
      vehicles: 2.5,
    },
  },
  {
    category: "infrastructure",
    aliases: ["infrastructure", "transport", "transportation"],
    lineShare: 1,
    percent: {
      construction_services: 21,
      steel: 10,
      building_materials: 10,
      chemicals: 8,
      timber: 8,
      oil: 5,
      coal: 5,
      vehicles: 4,
      rare_earth: 4,
      natural_gas: 4,
      consulting_services: 3,
      iron: 3,
    },
  },
];

/** Non-healthcare government purchase rows for publicBuyerFunding. */
export const GOVERNMENT_CONSUMER_ECONOMY_DEMAND: readonly GovernmentDemandRow[] =
  GOVERNMENT_NON_HEALTHCARE_MIXES.flatMap((line) =>
    (Object.entries(line.percent) as [CommodityType, number][])
      .filter(([, pct]) => pct > 0)
      .map(([commodity, pct]) => ({
        category: line.category,
        aliases: line.aliases,
        commodity,
        rate: 0,
        plantSliceFraction: (pct / 100) * line.lineShare,
      }))
  );

/**
 * Normalizes both baskets and blends `share` of the way from `base` to `target`.
 */
export function blendWeights(base: Weights, target: Weights, share: number): Weights {
  const s = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  const sum = (w: Weights) => Object.values(w).reduce<number>((t, v) => t + (v ?? 0), 0);
  const baseTotal = sum(base);
  const targetTotal = sum(target);
  const out: Partial<Record<CommodityType, number>> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(target)] as CommodityType[]);
  for (const k of [...keys].sort()) {
    const b = baseTotal > 0 ? (base[k] ?? 0) / baseTotal : 0;
    const t = targetTotal > 0 ? (target[k] ?? 0) / targetTotal : 0;
    const w = b * (1 - s) + t * s;
    if (w > 0) out[k] = w;
  }
  return out;
}

/** Blends government purchase rows from `base` to `target` by `share`. */
export function blendGovernmentRows(
  base: readonly GovernmentDemandRow[],
  target: readonly GovernmentDemandRow[],
  share: number
): GovernmentDemandRow[] {
  const s = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  return [
    ...base.map((r) => ({ ...r, plantSliceFraction: r.plantSliceFraction * (1 - s) })),
    ...target.map((r) => ({ ...r, plantSliceFraction: r.plantSliceFraction * s })),
  ].filter((r) => r.plantSliceFraction > 0);
}

/**
 * Additive precursor pull-through for consumer-facing and industrial sectors.
 * Unlike a re-normalized substitution, these genuinely increase upstream pull
 * for raw materials (fertilizers, coal, iron, oil, natural gas, timber, rare
 * earth, chemicals, plastics) while clamping total input share to preserve
 * healthy corporate gross margins.
 */
export const PRECURSOR_RECIPE_ADDITIONS: Readonly<Record<string, Weights>> = {
  agriculture: { fertilizers: 0.05, oil: 0.02 },
  energy: { coal: 0.04, natural_gas: 0.03, iron: 0.015 },
  real_estate: { timber: 0.035, building_materials: 0.02 },
  retail: { plastics: 0.025, chemicals: 0.015 },
  manufacturing: { iron: 0.03, coal: 0.02, oil: 0.015 },
  chemical_industries: { natural_gas: 0.04, coal: 0.02 },
  healthcare: { chemicals: 0.03, pharmaceuticals: 0.03 },
  logistics: { oil: 0.05, steel: 0.015 },
  telecommunications: { rare_earth: 0.025, steel: 0.015 },
  technology: { rare_earth: 0.03, chemicals: 0.02, plastics: 0.02 },
  media: { energy: 0.03, network_services: 0.03, timber: 0.015 },
};

/**
 * Maximum base-price input cost share allowed when adding precursor pull,
 * leaving at least ~30% gross value-added headroom for wages, site bills, and
 * healthy corporate profit.
 */
export const MAX_PRECURSOR_INPUT_COST_SHARE = 0.7;

/**
 * Adds precursor commodity demand to a sector's recipe without cannibalizing
 * existing inputs, scaling only the added increment if needed to stay under
 * `MAX_PRECURSOR_INPUT_COST_SHARE` (or the recipe's existing total if already above).
 */
export function applyPrecursorRecipePull(
  sectorType: string,
  demand: Weights,
  share: number
): Partial<Record<CommodityType, number>> {
  const additions = PRECURSOR_RECIPE_ADDITIONS[sectorType];
  const s = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  const out: Partial<Record<CommodityType, number>> = {};
  let existingTotal = 0;
  for (const [k, v] of Object.entries(demand) as [CommodityType, number][]) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = v;
      existingTotal += v;
    }
  }
  if (!additions || !(s > 0)) return out;
  const headroom = Math.max(0, MAX_PRECURSOR_INPUT_COST_SHARE - existingTotal);
  const rawAdded = Object.values(additions).reduce<number>(
    (sum, v) => sum + (typeof v === "number" && Number.isFinite(v) && v > 0 ? v * s : 0),
    0
  );
  if (!(rawAdded > 0)) return out;
  // When a recipe already sits near the margin cap, preserve existing inputs
  // and gently blend in at most half the additions scaled to fit headroom; if
  // headroom is zero, allocate a small 8% slice of existing inputs to precursors
  // so every chain still pulls raw materials without erasing gross margin.
  if (headroom > 0) {
    const addScale = Math.min(1, headroom / rawAdded);
    for (const [k, v] of Object.entries(additions) as [CommodityType, number][]) {
      const extra = v * s * addScale;
      if (extra > 0) out[k] = (out[k] ?? 0) + extra;
    }
    return out;
  }
  const smallSlice = Math.min(rawAdded, existingTotal * 0.08);
  const renormalize = existingTotal / (existingTotal + smallSlice);
  for (const k of Object.keys(out) as CommodityType[]) out[k] = (out[k] ?? 0) * renormalize;
  for (const [k, v] of Object.entries(additions) as [CommodityType, number][]) {
    const extra = ((v * s) / rawAdded) * smallSlice * renormalize;
    if (extra > 0) out[k] = (out[k] ?? 0) + extra;
  }
  return out;
}

/**
 * Real Macro Consumer Scale & Honest External National Consumer Buyer:
 * zero minted cash enters household wallets; unmodeled national shoppers
 * (`(1 - plantShare) x population x medianIncome`) buy unsold consumer goods
 * strictly in the residual after-market pass, burning unspent budget at close
 * and tapering to 0 as modeled corporations reach 100% of national GDP.
 */

/** Share of gross household earned income spent on consumer goods/services. */
export const HOUSEHOLD_CONSUMPTION_PROPENSITY = 0.72;
/** Default labor-force participation when a state metric is absent. */
export const DEFAULT_LABOR_PARTICIPATION = 0.62;
/** Default unemployment rate when a state metric is absent. */
export const DEFAULT_UNEMPLOYMENT_RATE = 0.05;
/** Floor capture share for young worlds with very few plants. */
export const MIN_CONSUMER_CAPTURE_SHARE = 5e-5;
/** Bounds on affordability damping when consumer prices move sharply. */
export const AFFORDABILITY_FACTOR_MIN = 0.75;
export const AFFORDABILITY_FACTOR_MAX = 1.15;
/**
 * Maximum share of a country's active consumer-sector output value that the
 * residual outside-economy national consumer buyer may absorb in a single turn
 * (prevents instant artificial demand spikes while still letting expanding
 * consumer corps win real share from unmodeled small businesses).
 */
export const EXTERNAL_CONSUMER_MAX_OUTPUT_SHARE = 0.45;
/**
 * Residual external national consumer bid price as a share of reference price.
 * Matches fair market price (+5% headroom for minor shortage asks) while
 * clearing strictly in `afterMarket: true` (`residualWideEconomyBuyers`) AFTER
 * all real closed-loop households, corporations, and governments clear first.
 */
export const EXTERNAL_CONSUMER_BID_RATIO = 1.05;

export interface StateMacroConsumerInput {
  stateId: string;
  countryId: string;
  /** State population (people). */
  population: number;
  /** Annual median income in anchor currency (local / FX rate). */
  medianIncomeAnchor: number;
  /** Fallback annual state GDP per turn in anchor currency when population/income are absent. */
  gdpAnchorPerTurn?: number;
  /** Labor participation in percent (0-100); absent uses DEFAULT_LABOR_PARTICIPATION. */
  laborParticipationPct?: number;
  /** Unemployment rate in percent (0-100); absent uses DEFAULT_UNEMPLOYMENT_RATE. */
  unemploymentRatePct?: number;
  /** Full-run gross value added per turn of active plants in this state (anchor units). */
  activePlantValueAddedAnchor: number;
  /** Active consumer-goods output value per turn in this state (anchor units). */
  activeConsumerOutputAnchor?: number;
  /** Average price ratio of consumer goods in this state (1.0 = base price). */
  consumerPriceRatio?: number;
}

export interface CountryMacroConsumerScale {
  countryId: string;
  /** Real national household consumer spending per turn (anchor). */
  macroIncomePerTurnAnchor: number;
  /** Active corporate value added per turn in this country (anchor). */
  activePlantVaAnchor: number;
  /** Active consumer-goods output value per turn in this country (anchor). */
  activeConsumerOutputAnchor: number;
  /** Modeled corporate economy's share of real national economy (0..1). */
  effectivePlantShare: number;
  /** Remaining unmodeled national economy share (0..1 = max(0, 1 - effectivePlantShare)). */
  unmodeledNationalShare: number;
  /** Maximum per-turn external national consumer spend allowed in residual pass (anchor). */
  externalConsumerBudgetAnchor: number;
}

export interface ExternalConsumerOrderSpec {
  id: string;
  accountId: string;
  countryId: string;
  commodity: CommodityType;
  book: string;
  units: number;
  maximumUnitPrice: number;
  maximumSpend: number;
  demandStep: number;
  eligibleOfferIds?: readonly string[];
}

function finiteNonNegative(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;
}

/**
 * Computes real macro household spending power per turn from population,
 * labor participation, employment rate, and median wage.
 */
export function macroHouseholdIncomePerTurn(input: {
  population: number;
  medianIncomeAnchor: number;
  turnsPerYear: number;
  laborParticipationPct?: number;
  unemploymentRatePct?: number;
  fallbackGdpPerTurnAnchor?: number;
}): number {
  const turns =
    Number.isFinite(input.turnsPerYear) && input.turnsPerYear > 0 ? input.turnsPerYear : 48;
  const pop = finiteNonNegative(input.population);
  const median = finiteNonNegative(input.medianIncomeAnchor);
  if (pop > 0 && median > 0) {
    const participation =
      typeof input.laborParticipationPct === "number" &&
      Number.isFinite(input.laborParticipationPct)
        ? Math.min(0.85, Math.max(0.35, input.laborParticipationPct / 100))
        : DEFAULT_LABOR_PARTICIPATION;
    const unemployment =
      typeof input.unemploymentRatePct === "number" && Number.isFinite(input.unemploymentRatePct)
        ? Math.min(0.45, Math.max(0.01, input.unemploymentRatePct / 100))
        : DEFAULT_UNEMPLOYMENT_RATE;
    const activeEarners = pop * participation * (1 - unemployment);
    return activeEarners * (median / turns) * HOUSEHOLD_CONSUMPTION_PROPENSITY;
  }
  return finiteNonNegative(input.fallbackGdpPerTurnAnchor) * 0.6;
}

/**
 * Smooth affordability adjustment: cheaper consumer goods expand real volume,
 * while elevated prices gently damp purchasing power to prevent hyperinflation.
 */
export function consumerAffordabilityFactor(priceRatio: number | undefined): number {
  const ratio =
    typeof priceRatio === "number" && Number.isFinite(priceRatio) && priceRatio > 0
      ? priceRatio
      : 1;
  const raw = 1 / (0.65 + 0.35 * ratio);
  return Math.min(AFFORDABILITY_FACTOR_MAX, Math.max(AFFORDABILITY_FACTOR_MIN, raw));
}

/**
 * Computes per-state real macro consumer income and per-country modeled vs.
 * unmodeled economy shares. Zero cash is ever minted into household wallets.
 */
export function computeMacroConsumerScales(input: {
  states: readonly StateMacroConsumerInput[];
  turnsPerYear: number;
  /** Anchored opening capture share per country, if persisted. */
  openingCaptureByCountry?: ReadonlyMap<string, number>;
  /** Share of the consumer-economy model active (0..1). */
  share?: number;
}): {
  byCountry: Map<string, CountryMacroConsumerScale>;
  effectiveShareByCountry: Map<string, number>;
  macroIncomeByState: Map<string, number>;
} {
  const share = Math.min(1, Math.max(0, input.share ?? 1));
  const byCountry = new Map<string, CountryMacroConsumerScale>();
  const effectiveShareByCountry = new Map<string, number>();
  const macroIncomeByState = new Map<string, number>();
  if (input.states.length === 0 || !(share > 0)) {
    return { byCountry, effectiveShareByCountry, macroIncomeByState };
  }

  const countryMacro = new Map<string, number>();
  const countryGdp = new Map<string, number>();
  const countryVa = new Map<string, number>();
  const countryConsumerOut = new Map<string, number>();
  const countryPriceNum = new Map<string, number>();
  const countryPriceDen = new Map<string, number>();

  for (const s of input.states) {
    const macro = macroHouseholdIncomePerTurn({
      population: s.population,
      medianIncomeAnchor: s.medianIncomeAnchor,
      turnsPerYear: input.turnsPerYear,
      laborParticipationPct: s.laborParticipationPct,
      unemploymentRatePct: s.unemploymentRatePct,
      fallbackGdpPerTurnAnchor: s.gdpAnchorPerTurn,
    });
    macroIncomeByState.set(s.stateId, macro);
    countryMacro.set(s.countryId, (countryMacro.get(s.countryId) ?? 0) + macro);
    const gdp = finiteNonNegative(s.gdpAnchorPerTurn);
    countryGdp.set(s.countryId, (countryGdp.get(s.countryId) ?? 0) + gdp);
    const va = finiteNonNegative(s.activePlantValueAddedAnchor);
    countryVa.set(s.countryId, (countryVa.get(s.countryId) ?? 0) + va);
    const consOut = finiteNonNegative(s.activeConsumerOutputAnchor);
    countryConsumerOut.set(s.countryId, (countryConsumerOut.get(s.countryId) ?? 0) + consOut);
    const pr =
      typeof s.consumerPriceRatio === "number" &&
      Number.isFinite(s.consumerPriceRatio) &&
      s.consumerPriceRatio > 0
        ? s.consumerPriceRatio
        : 1;
    const w = macro > 0 ? macro : 1;
    countryPriceNum.set(s.countryId, (countryPriceNum.get(s.countryId) ?? 0) + pr * w);
    countryPriceDen.set(s.countryId, (countryPriceDen.get(s.countryId) ?? 0) + w);
  }

  for (const [countryId, macro] of [...countryMacro].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const activeVa = countryVa.get(countryId) ?? 0;
    const activeConsumerOut = countryConsumerOut.get(countryId) ?? 0;
    // Prefer actual state GDP per turn when present (exact parity with live AHD
    // plantEconomyShare); fall back to implied GDP (~macro / 0.60) only if absent.
    const actualGdpPerTurn = countryGdp.get(countryId) ?? 0;
    const denominatorGdp = actualGdpPerTurn > 0 ? actualGdpPerTurn : macro > 0 ? macro / 0.6 : 0;
    const measuredShare = denominatorGdp > 0 ? activeVa / denominatorGdp : 0;
    const opening = finiteNonNegative(input.openingCaptureByCountry?.get(countryId));
    const effectivePlantShare = Math.min(
      1,
      Math.max(MIN_CONSUMER_CAPTURE_SHARE, opening, measuredShare)
    );
    const unmodeledNationalShare = Math.max(0, 1 - effectivePlantShare);

    const avgPrice =
      (countryPriceDen.get(countryId) ?? 0) > 0
        ? (countryPriceNum.get(countryId) ?? 1) / (countryPriceDen.get(countryId) ?? 1)
        : 1;
    const affordability = consumerAffordabilityFactor(avgPrice);

    // Unmodeled citizens' consumer spend ceiling (fades smoothly to $0 at plantShare = 1.0),
    // capped at EXTERNAL_CONSUMER_MAX_OUTPUT_SHARE of active consumer output (or VA fallback)
    // so residual external demand grows only when real consumer supply is built.
    const unmodeledCeiling = unmodeledNationalShare * macro * affordability;
    const supplyBase = activeConsumerOut > 0 ? activeConsumerOut : activeVa;
    const supplyBound = supplyBase * EXTERNAL_CONSUMER_MAX_OUTPUT_SHARE * affordability;
    const externalConsumerBudgetAnchor = Math.min(unmodeledCeiling, supplyBound) * share;

    effectiveShareByCountry.set(countryId, effectivePlantShare);
    byCountry.set(countryId, {
      countryId,
      macroIncomePerTurnAnchor: macro,
      activePlantVaAnchor: activeVa,
      activeConsumerOutputAnchor: activeConsumerOut,
      effectivePlantShare,
      unmodeledNationalShare,
      externalConsumerBudgetAnchor,
    });
  }

  return { byCountry, effectiveShareByCountry, macroIncomeByState };
}

/**
 * Builds residual external national consumer purchase orders (`wide:<country>`)
 * exclusively for the 14 consumer goods. These orders settle ONLY in the
 * after-market pass (`residualWideEconomyBuyers`), never crowd out real
 * closed-loop households, never bail out industrial/raw commodities directly,
 * and return every unspent dollar at close.
 */
export function buildExternalConsumerMarketOrders(input: {
  scalesByCountry: ReadonlyMap<string, CountryMacroConsumerScale>;
  states: readonly { stateId: string; countryId: string; weight: number }[];
  accountId: (countryId: string) => string;
  referencePrice: (commodity: CommodityType, stateId: string) => number | null;
  isStateScoped: (commodity: CommodityType) => boolean;
  mapBook: (book: string, commodity: CommodityType, countryId: string) => string;
  privateHealthcareAccessByState?: ReadonlyMap<string, number>;
}): ExternalConsumerOrderSpec[] {
  const statesByCountry = new Map<string, Array<{ stateId: string; weight: number }>>();
  for (const s of input.states) {
    if (!s.countryId || !(finiteNonNegative(s.weight) > 0)) continue;
    const list = statesByCountry.get(s.countryId) ?? [];
    list.push({ stateId: s.stateId, weight: s.weight });
    statesByCountry.set(s.countryId, list);
  }

  const basketEntries = (Object.entries(CONSUMER_ECONOMY_BASKET) as [CommodityType, number][])
    .filter(([, w]) => w > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const basketTotal = basketEntries.reduce((s, [, w]) => s + w, 0);
  if (!(basketTotal > 0)) return [];

  const orders: ExternalConsumerOrderSpec[] = [];
  for (const [countryId, scale] of [...input.scalesByCountry].sort(([a], [b]) =>
    a < b ? -1 : 1
  )) {
    const budget = finiteNonNegative(scale.externalConsumerBudgetAnchor);
    if (!(budget > 0)) continue;
    const countryStates = (statesByCountry.get(countryId) ?? []).sort((a, b) =>
      a.stateId < b.stateId ? -1 : 1
    );
    if (countryStates.length === 0) continue;
    const weightTotal = countryStates.reduce((s, st) => s + st.weight, 0);
    if (!(weightTotal > 0)) continue;

    // Aggregate lines per (commodity, book) just like wideEconomyLines.
    const byKey = new Map<string, ExternalConsumerOrderSpec>();
    const addLine = (commodity: CommodityType, book: string, spend: number, refPrice: number) => {
      if (!(spend > 0) || !(refPrice > 0)) return;
      const bidPrice = refPrice * EXTERNAL_CONSUMER_BID_RATIO;
      const units = spend / bidPrice;
      const key = `${commodity}|${book}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.units += units;
        existing.maximumSpend += spend;
        existing.maximumUnitPrice = Math.min(existing.maximumUnitPrice, bidPrice);
      } else {
        byKey.set(key, {
          id: JSON.stringify(["wide-consumer", countryId, commodity, book]),
          accountId: input.accountId(countryId),
          countryId,
          commodity,
          book,
          units,
          maximumUnitPrice: bidPrice,
          maximumSpend: spend,
          demandStep: 1,
        });
      }
    };

    for (const st of countryStates) {
      const stateBudget = budget * (st.weight / weightTotal);
      const hcAccess = input.privateHealthcareAccessByState?.get(st.stateId);
      const adjustedWeights = basketEntries.map(([commodity, w]) => {
        const adj =
          commodity === "healthcare_services" &&
          typeof hcAccess === "number" &&
          Number.isFinite(hcAccess) &&
          hcAccess >= 0
            ? w * hcAccess
            : w;
        return [commodity, adj] as const;
      });
      const adjTotal = adjustedWeights.reduce((s, [, w]) => s + w, 0);
      if (!(adjTotal > 0)) continue;

      for (const [commodity, w] of adjustedWeights) {
        if (!(w > 0)) continue;
        const spend = stateBudget * (w / adjTotal);
        const scoped = input.isStateScoped(commodity);
        const refPrice = input.referencePrice(commodity, scoped ? st.stateId : "");
        if (refPrice == null || !(refPrice > 0)) continue;
        const book = scoped
          ? input.mapBook(`state:${st.stateId}`, commodity, countryId)
          : input.mapBook("world", commodity, countryId);
        addLine(commodity, book, spend, refPrice);
      }
    }

    for (const key of [...byKey.keys()].sort()) {
      orders.push(byKey.get(key)!);
    }
  }
  return orders;
}
