import { blendOutputGrowthSignal } from "../rules/outputVolume";
import { povertyAnchorOffset } from "@/lib/countries/rules/povertyAnchors";
import { shareWeightedGrowth } from "../rules/shareWeightedGrowth";
import {
  computeConsumptionTaxAdjustedGrowthRate,
  computeRealizedRevenueGrowthRate,
  computeTrailingRevenueGrowthRate,
  computeWeightedGrowthRate,
  sumRealizedRevenue,
  SECTOR_SIGNAL_MIN,
  SECTOR_SIGNAL_MAX,
  DEFAULT_BACKGROUND_GROWTH_RATE,
  INERTIA,
  MAX_POLICY_DELTA,
  NEUTRAL_GDP_GROWTH,
  OKUN_COEFFICIENT_DOWN,
  OKUN_COEFFICIENT_UP,
  UNEMPLOYMENT_INERTIA,
  UNEMPLOYMENT_MAX,
  UNEMPLOYMENT_MIN,
  type RevenueTrendBaseline,
} from "@/lib/turn/gdpGrowth";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { decayPovertyOffset, povertyTarget, type PovertyPolicyInput } from "../rules/poverty";
import { advanceOutputGap, GDP_GROWTH_BOUND } from "../outputGap";
import { blendToMeasured } from "../outputTrend";
import { tfpBasket } from "../potentialGrowth";
import type { FiscalTradeInputs } from "../providers";
import type { RegistryNode } from "../types";
import type { EconomicModelState } from "@/lib/constants/economicModels";
import { concentrationMultiplier } from "@/lib/economicModels/effects";
import {
  labourWageIncomePassthrough,
  labourUnemploymentWagePressure,
  labourUnemploymentAutomationPressure,
} from "@/lib/labour/laborCost";
import { labourUnemploymentTightnessPressure } from "@/lib/labour/labourMarket";
import { legacyEmploymentSmoothing, type EmploymentResult } from "@/lib/labour/rules/employment";

/** Per-state payload the phase extracts from `sectorRevenueTaxProvider` for one state. */
export interface SectorRevenueTaxPayload {
  owned: Array<{
    revenue: number;
    currentGrowthRate: number;
    sectorType?: OperatingSectorType;
    realizedRevenue?: number;
    hostRevenue?: number;
    hostRealizedRevenue?: number;
  }>;
  background: Array<{ revenue: number; sectorType?: OperatingSectorType }>;
  federalSalesTax: number;
  stateSalesTax: number;
  countryId: string;
  /** §6.1 (P7b): the region's LAGGED economic model, for sector GDP concentration. */
  model?: EconomicModelState;
  /**
   * P2/D7: `marketSystemMode >= "plants"`. When true the owned-sector
   * contribution to the cyclical signal switches from `currentGrowthRate` (now
   * vestigial — capacity, not the growth field, drives revenue) to the region's
   * annualized realized-revenue delta, and the background 0.5 pin drops out.
   */
  plantsEnabled?: boolean;
  /**
   * P2/D7: Σ owned-sector realized revenue persisted for this region on a PRIOR
   * turn, plus the turn gap since. Same unit as `realizedRevenueNow` (host
   * currency once `sectorRealizedRevenueUnit === "host"`, else the legacy ₳
   * snapshot). Absent on the flip turn / unseeded regions → legacy signal.
   */
  realizedRevenuePrev?: number;
  turnsSincePrev?: number;
  /**
   * This turn's Σ owned realized revenue in the same unit as `realizedRevenuePrev`.
   * The phase computes it so the node does not have to know host vs ₳. When
   * omitted the node falls back to summing `owned` (legacy ₳ path).
   */
  realizedRevenueNow?: number;
  /**
   * Trailing revenue trend (plants + host only): this turn's revenue-level EMA
   * and the matured snapshot baseline the phase selected. When both are present
   * the node measures growth over the baseline span instead of annualizing one
   * turn's delta by 48 — the one-turn path stays as the cold-start fallback.
   */
  /** Constant-price production trend, preferred once a baseline matures. */
  outputEmaNow?: number;
  outputHistorySpanTurns?: number;
  outputTrendBaseline?: RevenueTrendBaseline | null;
  revenueEmaNow?: number;
  revenueTrendBaseline?: RevenueTrendBaseline | null;
}

/**
 * Sector growth: the revenue-weighted, consumption-tax-adjusted cyclical
 * signal (the supply/production path). Feeds the gdpGrowth node, which
 * reverts it toward potential via the output gap. An INERTIA EMA smooths
 * this series; the gap-closure is a separate series.
 */
/**
 * Net-exports coupling weight (T5): how strongly LAGGED `tradeGrowth`'s deviation
 * from the world baseline tilts the cyclical sector signal. Lagged + baseline-
 * centered so it is parity-neutral at the steady state (no same-turn oscillation,
 * cold-start safe). First-pass; pinned by the Laffer/sim calibration tests.
 */
export const TRADE_NX_WEIGHT = 0.15;

export const sectorGrowthNode: RegistryNode = {
  id: "economic.sectorGrowth",
  categoryId: "economic",
  metricId: "sectorGrowth",
  kind: "derived",
  // The lagged tradeGrowth edge feeds the net-exports impulse (T5); lagged so the
  // trade↔output loop is cross-turn-damped (and registry-node prev is populated
  // by the phase, so no extra projection is needed).
  inputs: [
    { provider: "sectorRevenueTax" },
    { provider: "fiscalTradeInputs" },
    { lagged: "economic.tradeGrowth" },
  ],
  bounds: [SECTOR_SIGNAL_MIN, SECTOR_SIGNAL_MAX],
  inertia: INERTIA,
  maxPolicyDelta: MAX_POLICY_DELTA,
  // The only writer of this node's policy delta is the crisis path (GDP rate
  // shocks reroute here). Without decay a shock was frozen at the cap for the
  // rest of the world: a 24-turn tick crisis left a permanent -4 points of
  // growth after it resolved. Same 10% per turn erosion as the other crisis
  // targets; a running tick crisis still builds the delta toward the cap.
  policyDeltaDecay: 0.9,
  decimals: 3,
  compute: (ctx) => {
    const p = ctx.providers["sectorRevenueTax"] as SectorRevenueTaxPayload | undefined;
    if (!p) return DEFAULT_BACKGROUND_GROWTH_RATE;
    // §6.1 (P7b): concentrate the weighted average toward the region's model's
    // aligned sectors (lagged; parity-neutral when p.model is absent / mixed).
    const legacySector = computeWeightedGrowthRate(p.owned, p.background, (st) =>
      concentrationMultiplier(p.model, st)
    );
    // P2/D7 (plants): realized-revenue delta replaces the vestigial growth-rate
    // average. Region level, background mass excluded, pre-clamped to the node
    // bounds. No baseline yet (flip turn) → legacy signal, so the cutover turn
    // cannot spike the EMA. Non-plants is untouched (byte-identical).
    const realizedNow =
      typeof p.realizedRevenueNow === "number" && Number.isFinite(p.realizedRevenueNow)
        ? p.realizedRevenueNow
        : sumRealizedRevenue(p.owned, true);
    // Trailing trend first (noise-proof), one-turn delta as the cold-start
    // fallback while the snapshot log matures, legacy weighted average last.
    // The money trend is nominal: strip the lagged inflation so the real output
    // gap does not integrate the price level (and the Phillips term it feeds).
    const trade = ctx.providers["fiscalTradeInputs"] as FiscalTradeInputs | undefined;
    const inflation = trade?.inflationRate;
    const trailingSignal = p.plantsEnabled
      ? computeTrailingRevenueGrowthRate(
          p.revenueEmaNow,
          p.revenueTrendBaseline,
          TURNS_PER_YEAR,
          inflation
        )
      : null;
    const outputSignal = p.plantsEnabled
      ? computeTrailingRevenueGrowthRate(p.outputEmaNow, p.outputTrendBaseline, TURNS_PER_YEAR)
      : null;
    const plantsSignal =
      trailingSignal ??
      (p.plantsEnabled
        ? computeRealizedRevenueGrowthRate(
            realizedNow,
            p.realizedRevenuePrev,
            p.turnsSincePrev,
            TURNS_PER_YEAR,
            inflation
          )
        : null);
    const blended = blendOutputGrowthSignal(
      plantsSignal ?? legacySector,
      outputSignal,
      p.outputHistorySpanTurns ?? p.outputTrendBaseline?.spanTurns ?? 0
    );
    // Plants: owned companies are a slice of the region, so their growth moves
    // regional output only in proportion to their share; the rest of the
    // economy grows at the background rate. The legacy average already weighs
    // owned and background revenue.
    const sector =
      p.plantsEnabled && plantsSignal !== null
        ? shareWeightedGrowth({
            ownedSignal: blended,
            backgroundRate: DEFAULT_BACKGROUND_GROWTH_RATE,
            ownedRevenue: p.owned.reduce((sum, row) => sum + row.revenue, 0),
            backgroundRevenue: p.background.reduce((sum, row) => sum + row.revenue, 0),
          })
        : blended;
    const taxAdjusted = computeConsumptionTaxAdjustedGrowthRate(
      sector,
      p.federalSalesTax,
      p.stateSalesTax,
      p.countryId
    );
    // Net-exports impulse: trade growth above the world baseline adds demand,
    // below it subtracts. Missing prev → baseline → zero impulse (parity).
    const tradeGrowthLagged = ctx.prev["economic.tradeGrowth"] ?? WORLD_TRADE_BASELINE;
    return taxAdjusted + TRADE_NX_WEIGHT * (tradeGrowthLagged - WORLD_TRADE_BASELINE);
  },
};

/**
 * gdpGrowth node: the MEASURED real output growth. Headline growth is the
 * sector signal (physical constant-price output trend, crisis shocks and the
 * net-exports / consumption-tax terms on top, smoothed by its own EMA), with no
 * pull toward a calibrated potential.
 *
 * The legacy form (`potential + realized output-gap change`, P1c-2) is kept only
 * to blend a live world across the cutover: the phase seeds the blend weight
 * (`economic.realOutputBlendWeight`, 0 → 1 over REAL_OUTPUT_BLEND_TURNS) and the
 * legacy gap (`economic.outputGapPrev`). Weight 1 (the default, and every fresh
 * world) is exactly the sector signal.
 */
/**
 * Share of supply-side `potentialGrowth` (Solow capital stock from primeRate,
 * public CapEx, corporate CapEx, TFP, democratic health, and war destruction)
 * blended into headline `gdpGrowth` alongside realized `sectorGrowth`.
 */
export const GDP_POTENTIAL_SUPPLY_WEIGHT = 0.35;

export const gdpGrowthNode: RegistryNode = {
  id: "economic.gdpGrowth",
  categoryId: "economic",
  metricId: "gdpGrowth",
  kind: "derived",
  inputs: ["economic.sectorGrowth"],
  bounds: [...GDP_GROWTH_BOUND],
  inertia: 0,
  maxPolicyDelta: 0,
  decimals: 3,
  compute: (ctx) => {
    const sector = ctx.current["economic.sectorGrowth"] ?? 0;
    const potential = ctx.current["economic.potentialGrowth"];
    const weight = ctx.current["economic.realOutputBlendWeight"] ?? 1;
    const measured =
      typeof potential === "number" && Number.isFinite(potential)
        ? (1 - GDP_POTENTIAL_SUPPLY_WEIGHT) * sector + GDP_POTENTIAL_SUPPLY_WEIGHT * potential
        : sector;
    if (weight >= 1) return measured;
    const prevGap = ctx.current["economic.outputGapPrev"] ?? 0;
    const legacy = advanceOutputGap(
      prevGap,
      sector,
      potential ?? NEUTRAL_GDP_GROWTH,
      TURNS_PER_YEAR
    ).gdpGrowth;
    return blendToMeasured(legacy, measured, weight);
  },
};

/**
 * Unemployment reads the phase's regional employment counts without a second
 * smoothing pass or direct policy-point bonuses. The legacy fallback below
 * applies only when civilian labor-force data is unavailable.
 *
 * Legacy path: Okun's law on gdpGrowth, a VALUE-EMA with no policy delta
 * (maxPolicyDelta:0): target = clamp(prevUnemployment − okun·gdpDeviation), then
 * 0.85·prev + 0.15·target. `prevSimBaseline["economic.unemploymentRate"]` is the
 * prior VALUE (defaulted to 4.5), used for both the Okun prev term and the EMA
 * blend. decimals 2; bounds [1,15] (floor matches metricDefinitions minValue 1;
 * ceiling tighter than the def's Depression-level 25).
 *
 * A wage-index Δ and a separate automation
 * Δ each add a one-time labor-demand bump, summed and applied AFTER the Okun
 * target/clamp (leaving Okun's invariants untouched), then re-clamped.
 *
 * `economic.labourTightness` (seeded from the prior turn's doc, deliberately NOT
 * a declared `inputs` edge, so the topo order is untouched and no cycle is
 * possible) adds a LEVEL channel: sustained tight holds the target below Okun,
 * sustained slack above. Capped per turn; absent reads exactly 0.
 */
export const unemploymentNode: RegistryNode = {
  id: "economic.unemploymentRate",
  categoryId: "economic",
  metricId: "unemploymentRate",
  kind: "derived",
  inputs: ["economic.gdpGrowth"],
  bounds: [UNEMPLOYMENT_MIN, 100],
  // The employment stock already advances once per turn. Smoothing it again
  // would make the displayed unemployment disagree with employed headcounts.
  inertia: 0,
  maxPolicyDelta: 0,
  decimals: 2,
  compute: (ctx) => {
    const employment = ctx.providers.regionalEmployment as EmploymentResult | undefined;
    if (employment) return employment.unemployment;
    const gdp = ctx.current["economic.gdpGrowth"] ?? 0;
    const prevRaw = ctx.prevSimBaseline["economic.unemploymentRate"];
    const prevUnemployment = Number.isFinite(prevRaw) ? prevRaw : 4.5;
    // Okun off growth vs the economy's own measured trend (outputTrend.ts), so
    // steady growth at any pace is employment-neutral and a slowdown below the
    // trend raises unemployment. The phase seeds the reference already blended
    // from the legacy potential across the cutover; potential, then the old
    // fixed 2.0, are the fallbacks when it is not seeded.
    const reference =
      ctx.current["economic.trendGrowth"] ??
      ctx.current["economic.potentialGrowth"] ??
      NEUTRAL_GDP_GROWTH;
    const gdpDeviation = gdp - reference;
    const okunCoeff = gdpDeviation > 0 ? OKUN_COEFFICIENT_DOWN : OKUN_COEFFICIENT_UP;
    const okunTarget = Math.max(
      UNEMPLOYMENT_MIN,
      Math.min(UNEMPLOYMENT_MAX, prevUnemployment - gdpDeviation * okunCoeff)
    );
    const wageDelta = ctx.current["economic.labourWageIndexDelta"] ?? 0;
    const automationDelta = ctx.current["economic.automationIndexDelta"] ?? 0;
    const tightness = ctx.current["economic.labourTightness"];
    const labourPressure =
      labourUnemploymentWagePressure(wageDelta) +
      labourUnemploymentAutomationPressure(automationDelta) +
      labourUnemploymentTightnessPressure(typeof tightness === "number" ? tightness : undefined);
    const target = Math.max(
      UNEMPLOYMENT_MIN,
      Math.min(UNEMPLOYMENT_MAX, okunTarget + labourPressure)
    );
    return legacyEmploymentSmoothing(prevUnemployment, target, UNEMPLOYMENT_INERTIA);
  },
};

/**
 * Poverty is a population-share proxy, not a household survey. V2 relief is
 * based on current laws' delivered funding, not booked legacy social budgets.
 * Unattributed old offsets decay; active law and Cabinet effects shift the
 * target afresh rather than accumulating a permanent percentage-point bonus.
 */
export const povertyRateNode: RegistryNode = {
  id: "economic.povertyRate",
  categoryId: "economic",
  metricId: "povertyRate",
  kind: "derived",
  // Bounds must span every ERA. [3,35] ceiling snapped TR_SEA's authored 68
  // (and GR rural 40–48) down to 35 on turn 1. Match metricDefinitions [3,80].
  inputs: [
    "economic.unemploymentRate", // live engine node → topo edge
    "social.incomeInequality", // live social node (P3a) → topo edge
    { spending: "social" },
    { lagged: "publicSafety.crimeRate" },
    { provider: "povertyPolicy" },
  ],
  bounds: [3, 80],
  inertia: 0.85,
  // 2dp storage (P3b): the lagged crime term moves the target ~0.04/turn —
  // below 1dp's half-grain, where policy-delta preservation reabsorbs every
  // step (the P2c rounding-plateau class) and the crime→poverty edge dies.
  decimals: 2,
  baselineDecimals: 6,
  decayPolicyDelta: (delta, ctx) =>
    decayPovertyOffset(delta, ctx.providers.povertyPolicy !== undefined),
  compute: (ctx) =>
    povertyTarget({
      anchorOffset: povertyAnchorOffset(ctx.countryId),
      unemployment: ctx.current["economic.unemploymentRate"],
      inequality: ctx.current["social.incomeInequality"],
      crime: ctx.prev["publicSafety.crimeRate"],
      socialSpending: ctx.spending["social"],
      policy: ctx.providers.povertyPolicy as PovertyPolicyInput | undefined,
    }),
};

/**
 * medianIncome — RELATIVE form (P3a): incomes are local-currency across six
 * economies, so the node NEVER anchors absolutes — it grows its own prior
 * simBaseline by the wage-growth rate (productivity + labor-market tightness),
 * per turn. inertia 0 (the compute itself is the increment); the policy delta
 * (e.g. minimum-wage acts) rides on top.
 *
 * v2-2: a CHANGE in the labour wage
 * index adds a one-time impulse to wageGrowthAnnualPct via
 * `labourWageIncomePassthrough`. Read from `ctx.current` rather than declared
 * in `inputs` — the phase seeds it manually (like potentialGrowth/
 * outputGapPrev) so the gate can live at the read site instead of the write
 * site (the corp turn writes the field at the lower "wages" tier). Absent ⇒
 * 0 — byte-identical to pre-v2-2 behaviour.
 */
export const medianIncomeNode: RegistryNode = {
  id: "economic.medianIncome",
  categoryId: "economic",
  metricId: "medianIncome",
  kind: "derived",
  // Bounds must span every ERA: NG NORTH_EAST authors 100, JP 600-900, CN
  // 320-480 on the 1953 seed scale; ceilings must cover 1991 TR old-lira
  // medians. Match metricDefinitions [0, 1_000_000_000].
  inputs: ["economic.productivityGrowth", "economic.unemploymentRate"],
  bounds: [0, 1_000_000_000],
  inertia: 0,
  // The value stays whole currency units; the growth baseline carries 6dp so a
  // small step on a low-unit income accumulates instead of rounding away.
  // 1e9 x 1e6 stays inside double precision.
  decimals: 0,
  baselineDecimals: 6,
  compute: (ctx) => {
    const id = "economic.medianIncome";
    const base = Number.isFinite(ctx.prevSimBaseline[id])
      ? ctx.prevSimBaseline[id]
      : Number.isFinite(ctx.prev[id])
        ? ctx.prev[id]
        : 50_000;
    const productivity = ctx.current["economic.productivityGrowth"] ?? 1.2; // %/yr
    const unemployment = ctx.current["economic.unemploymentRate"] ?? 5;
    const tightness = (5 - unemployment) * 0.3; // tight labor market bids wages up
    const labourPressure = labourWageIncomePassthrough(
      ctx.current["economic.labourWageIndexDelta"] ?? 0
    );
    const wageGrowthAnnualPct = productivity + tightness + labourPressure;
    return base * (1 + wageGrowthAnnualPct / 100 / TURNS_PER_YEAR);
  },
};

/**
 * costOfLiving — 100-centered index driven by urbanization, live inflation
 * pressure, and the household consumer basket price index (HPI).
 */
export const costOfLivingNode: RegistryNode = {
  id: "economic.costOfLiving",
  categoryId: "economic",
  metricId: "costOfLiving",
  kind: "derived",
  inputs: ["population.urbanizationRate", { provider: "fiscalTradeInputs" }],
  bounds: [40, 200],
  inertia: 0.7,
  policyDeltaDecay: 0.96,
  decimals: 2, // 2dp: cabinet effects (≤0.05/turn) are reabsorbed at a coarser grain — bug #0800
  compute: (ctx) => {
    const urbanization = ctx.current["population.urbanizationRate"] ?? 55;
    const trade = ctx.providers["fiscalTradeInputs"] as FiscalTradeInputs | undefined;
    const inflationPressure =
      trade && typeof trade.inflationRate === "number" && Number.isFinite(trade.inflationRate)
        ? Math.max(-15, Math.min(55, (trade.inflationRate - 2) * 2.5))
        : 0;
    const hpiPressure =
      trade &&
      typeof trade.householdPriceIndex === "number" &&
      Number.isFinite(trade.householdPriceIndex) &&
      trade.householdPriceIndex > 0
        ? Math.max(-15, Math.min(35, (trade.householdPriceIndex - 1) * 25))
        : 0;
    return 100 + (urbanization - 55) * 0.3 + inflationPressure + hpiPressure;
  },
};

/**
 * productivityGrowth — the surfaced TFP readout (P2d), animated from the SAME
 * basket formula that drives potential growth, so the metric and the engine
 * input agree (any level difference is the preserved seed delta — the universal
 * coexistence story). skill/transport are same-turn node reads; rdIntensity /
 * urbanizationRate come via seedCurrent (policy roots, not yet animated).
 * The phase's potential-growth basket reads PREV values (the C3 lag); this node
 * reads same-turn — a one-turn skew, irrelevant at these inertias.
 */
const productivityGrowthNode: RegistryNode = {
  id: "economic.productivityGrowth",
  categoryId: "economic",
  metricId: "productivityGrowth",
  kind: "derived",
  // Bounds must span every ERA. [−3,6] ceiling snapped JP's authored 1953
  // recovery productivity (8.0) down to 6 on turn 1. Match metricDefinitions
  // [−3,12].
  inputs: [
    "education.workforceSkill",
    "infrastructure.transportEfficiency",
    "infrastructure.broadbandAccess",
    "infrastructure.powerGridReliability",
    "economic.rdIntensity", // seedCurrent (root)
    "population.urbanizationRate", // seedCurrent (root)
  ],
  bounds: [-3, 12],
  inertia: 0.9,
  decimals: 2,
  compute: (ctx) =>
    tfpBasket({
      rdIntensity: ctx.current["economic.rdIntensity"],
      workforceSkill: ctx.current["education.workforceSkill"],
      transportEfficiency: ctx.current["infrastructure.transportEfficiency"],
      broadbandAccess: ctx.current["infrastructure.broadbandAccess"],
      powerGridReliability: ctx.current["infrastructure.powerGridReliability"],
      urbanizationRate: ctx.current["population.urbanizationRate"],
    }),
};

/**
 * Real-wage growth clamp (annualized %). The medianIncome stock can lurch on a
 * one-turn minimum-wage policy delta or a labor-market swing; clamping the REAL
 * component keeps a single act from compounding the income-tax base absurdly.
 * The nominal inflation pass-through (below) is intentionally OUTSIDE this clamp
 * so hyperinflation still flows into nominal wages.
 */
export const REAL_WAGE_CLAMP: readonly [number, number] = [-5, 15];

/**
 * Fraction of LAGGED inflation that passes through into nominal wage growth
 * (first-pass; pinned by the BR-1991 calibration test in T7). Low by design: in
 * hyperinflation nominal wages chase prices with a lag, so only a slice
 * compounds the income-tax base each turn rather than the full price level.
 */
export const WAGE_INFLATION_PASSTHROUGH = 0.1;

/**
 * wageGrowth — the ANNUAL wage-growth rate (display %) that compounds the
 * income-tax base. Two components:
 *   REAL    = annualized per-turn growth of the (inflation-free) medianIncome
 *             stock — `((cur−prev)/prev)·TURNS_PER_YEAR·100` — CLAMPED.
 *   NOMINAL = `WAGE_INFLATION_PASSTHROUGH × laggedInflation` (from the
 *             fiscalTradeInputs provider; lagged so the wage↔inflation loop is a
 *             cross-turn damped cycle, never same-turn), NOT clamped.
 * medianIncome is a registry node: `cur` is its same-turn value (topo-ordered
 * before this node) and `prev` is last turn's value (phase populates both). The
 * value is an ANNUAL rate; the per-turn `fiscalBaseGrowth` phase slices it by
 * TURNS_PER_YEAR when it compounds the tax base.
 */
export const wageGrowthNode: RegistryNode = {
  id: "economic.wageGrowth",
  categoryId: "economic",
  metricId: "wageGrowth",
  kind: "derived",
  inputs: ["economic.medianIncome", { provider: "fiscalTradeInputs" }],
  bounds: [-10, 600],
  inertia: 0.6,
  policyDeltaDecay: 0.96,
  decimals: 1,
  compute: (ctx) => {
    const id = "economic.medianIncome";
    const cur = ctx.current[id];
    const prev = ctx.prev[id];
    const trade = ctx.providers["fiscalTradeInputs"] as FiscalTradeInputs | undefined;
    const laggedInflation = trade?.inflationRate ?? 2;
    let real = 0;
    if (Number.isFinite(cur) && Number.isFinite(prev) && prev > 0) {
      real = ((cur - prev) / prev) * TURNS_PER_YEAR * 100;
    }
    const realClamped = Math.max(REAL_WAGE_CLAMP[0], Math.min(REAL_WAGE_CLAMP[1], real));
    if (trade?.consumerExpectationsEnabled === true) {
      const expInfl = trade.expectedInflation ?? laggedInflation;
      const target = trade.targetInflation ?? 2;
      // Moderate nominal wage adjustment during deflation so recessions do not
      // show runaway real wage booms, while still resisting extreme cuts.
      if (laggedInflation < 0) {
        return realClamped + Math.max(-3.0, laggedInflation * 0.35);
      }
      const passthrough = expInfl > target + 3 ? 0.65 : 0.35;
      return realClamped + passthrough * laggedInflation;
    }
    return realClamped + WAGE_INFLATION_PASSTHROUGH * laggedInflation;
  },
};

/**
 * tradeGrowth calibration (first-pass; pinned by the Laffer/sim tests in T7).
 * `WORLD_TRADE_BASELINE` is the neutral global trade tailwind; tariffs and a high
 * foreign-corporate tax are wedges that suppress it (the protectionist Laffer
 * cost); active FTA partners, economic-bloc membership, a weak currency, and a
 * competitive manufacturing base lift it.
 */
export const WORLD_TRADE_BASELINE = 2.5;
export const TARIFF_WEDGE_K = 0.15; // pp of tradeGrowth lost per 1% tariff
const FOREIGN_TAX_WEDGE_K = 0.03; // pp lost per 1% foreign-corporate tax
export const FTA_OPENNESS_K = 0.4; // pp gained per active FTA partner
export const BLOC_MEMBER_BONUS = 1.0; // pp gained for economic-bloc membership
const FOREX_COMPETITIVENESS_K = 2.0; // pp per unit of currency weakness (rate/base−1)
const MANUFACTURING_DRIFT_K = 0.02; // pp per point of mfg competitiveness vs ref
const MANUFACTURING_REF = 60; // neutral manufacturingCompetitiveness

/**
 * tradeGrowth — the ANNUAL trade/import growth rate (display %) that compounds
 * the trade/tariff tax base. An emergent trade-Laffer curve: raising tariffs
 * (or a punitive foreign-corporate tax) shrinks the base growth, so receipts
 * (rate × shrinking base) turn over. Lifted by FTA partners, economic-bloc
 * membership, a weak (export-competitive) currency, and manufacturing strength.
 * All external inputs come from the `fiscalTradeInputs` provider (P0-R1);
 * `manufacturingCompetitiveness` is a seedCurrent root (its stored value).
 * Applied per-turn downstream (fiscalBaseGrowth slices it by TURNS_PER_YEAR).
 */
export const tradeGrowthNode: RegistryNode = {
  id: "economic.tradeGrowth",
  categoryId: "economic",
  metricId: "tradeGrowth",
  kind: "derived",
  inputs: [{ provider: "fiscalTradeInputs" }, "economic.manufacturingCompetitiveness"],
  bounds: [-30, 30],
  inertia: 0.6,
  policyDeltaDecay: 0.96,
  decimals: 1,
  compute: (ctx) => {
    const t = ctx.providers["fiscalTradeInputs"] as FiscalTradeInputs | undefined;
    const baseTariff = t?.tariff ?? 0;
    const tariff =
      typeof t?.bilateralTariffAvg === "number" && Number.isFinite(t.bilateralTariffAvg)
        ? Math.max(baseTariff, t.bilateralTariffAvg)
        : baseTariff;
    const foreignTax = t?.foreignCorporateTax ?? 0;
    const ftaPartners = t?.ftaPartnerCount ?? 0;
    const blocMember = t?.blocMember ?? false;
    const forex = t?.forexStrength ?? 0;
    const mfg = ctx.current["economic.manufacturingCompetitiveness"] ?? MANUFACTURING_REF;
    const structural =
      WORLD_TRADE_BASELINE -
      TARIFF_WEDGE_K * tariff -
      FOREIGN_TAX_WEDGE_K * foreignTax +
      FTA_OPENNESS_K * ftaPartners +
      (blocMember ? BLOC_MEMBER_BONUS : 0) +
      FOREX_COMPETITIVENESS_K * forex +
      MANUFACTURING_DRIFT_K * (mfg - MANUFACTURING_REF);
    if (
      typeof t?.observedTradeGrowthPct === "number" &&
      Number.isFinite(t.observedTradeGrowthPct)
    ) {
      return 0.45 * t.observedTradeGrowthPct + 0.55 * structural;
    }
    return structural;
  },
};

// P6a axis metric (approval-excluded until the P6d cutover): the econ-right
// scoreboard anchor. Tax-level wiring lands with the P6c symmetry sweep.
export const economicFreedomNode: RegistryNode = {
  id: "economic.economicFreedom",
  categoryId: "economic",
  metricId: "economicFreedom",
  kind: "derived",
  inputs: ["economic.regulatoryBurden", "economic.smallBusinessFormation"],
  bounds: [0, 100],
  inertia: 0.9,
  policyDeltaDecay: 0.96,
  decimals: 2,
  compute: (ctx) => {
    const burden = ctx.current["economic.regulatoryBurden"] ?? 50; // root
    const smallBusiness = ctx.current["economic.smallBusinessFormation"] ?? 8; // root
    return 50 - (burden - 50) * 0.5 + (smallBusiness - 8) * 1.5;
  },
};

/**
 * consumerConfidence — per-state demand-side sentiment (0–100, neutral 60).
 * Mean-reverts (high inertia) toward a target set by local conditions: high
 * unemployment and cost of living depress it; a real-income cushion lifts it.
 * Crisis `$inc`s land on top as a policy delta, capped at ±25 and eroded 10%
 * per turn via policyDeltaDecay (S8) — inertia alone decays the BASELINE, not
 * the preserved delta, so without decay a one-time shock was frozen forever.
 * Approval-excluded (it is a driver of margins/valuation, not a scored
 * outcome). Feeds the consumerConfidence margin signal in
 * sectorMetricMarginProfiles.ts.
 */
export const consumerConfidenceNode: RegistryNode = {
  id: "economic.consumerConfidence",
  categoryId: "economic",
  metricId: "consumerConfidence",
  kind: "derived",
  inputs: ["economic.unemploymentRate", "economic.costOfLiving", { provider: "fiscalTradeInputs" }],
  bounds: [0, 100],
  inertia: 0.8,
  maxPolicyDelta: 25,
  policyDeltaDecay: 0.9,
  decimals: 1,
  compute: (ctx) => {
    const unemployment = ctx.current["economic.unemploymentRate"] ?? 5;
    const costOfLiving = ctx.current["economic.costOfLiving"] ?? 100; // 100-centered index
    const trade = ctx.providers["fiscalTradeInputs"] as FiscalTradeInputs | undefined;
    let priceInstabilityDrag = 0;
    if (trade?.consumerExpectationsEnabled === true) {
      const exp = trade.expectedInflation ?? trade.inflationRate ?? 2;
      const target = trade.targetInflation ?? 2;
      if (exp < -0.5) {
        priceInstabilityDrag = Math.min(18, (-exp - 0.5) * 3.0);
      } else if (exp > target + 1.5) {
        priceInstabilityDrag = Math.min(20, (exp - (target + 1.5)) * 2.0);
      }
    }
    return 60 - (unemployment - 5) * 2.5 - (costOfLiving - 100) * 0.3 - priceInstabilityDrag;
  },
};

/**
 * investorConfidence — per-state investment-side sentiment (0–100, neutral 60).
 * Mean-reverts toward a target lifted by local growth and a healthy small-business
 * formation rate. Crisis `$inc`s land as a policy delta, capped at ±25 and
 * eroded 10% per turn via policyDeltaDecay (S8; inertia only decays the
 * baseline, not the delta). Approval-excluded. Folded into
 * the share-price sentiment multiplier for HQ'd corps (applyPriceMultipliers.ts).
 * NOTE: distinct from the NATIONAL federalBudget.investorConfidence
 * (src/lib/nationalization/investorConfidence.ts) used for founding/sovereign premiums.
 */
export const investorConfidenceNode: RegistryNode = {
  id: "economic.investorConfidence",
  categoryId: "economic",
  metricId: "investorConfidence",
  kind: "derived",
  inputs: [
    "economic.gdpGrowth",
    "economic.smallBusinessFormation",
    { provider: "fiscalTradeInputs" },
  ],
  bounds: [0, 100],
  inertia: 0.8,
  maxPolicyDelta: 25,
  policyDeltaDecay: 0.9,
  decimals: 1,
  compute: (ctx) => {
    const gdp = ctx.current["economic.gdpGrowth"] ?? NEUTRAL_GDP_GROWTH;
    const smallBusiness = ctx.current["economic.smallBusinessFormation"] ?? 8; // root
    const trade = ctx.providers["fiscalTradeInputs"] as FiscalTradeInputs | undefined;
    let valuationDrag = 0;
    if (trade?.consumerExpectationsEnabled === true) {
      const exp = trade.expectedInflation ?? trade.inflationRate ?? 2;
      const target = trade.targetInflation ?? 2;
      if (exp < -0.5) {
        valuationDrag = Math.min(18, (-exp - 0.5) * 3.5);
      } else if (exp > target + 2.5) {
        valuationDrag = Math.min(20, (exp - (target + 2.5)) * 2.0);
      }
    }
    return 60 + (gdp - NEUTRAL_GDP_GROWTH) * 4 + (smallBusiness - 8) * 1.5 - valuationDrag;
  },
};

export const ECONOMIC_NODES: RegistryNode[] = [
  sectorGrowthNode,
  gdpGrowthNode,
  unemploymentNode,
  productivityGrowthNode,
  // P3a — the income/poverty cluster (economic side).
  medianIncomeNode,
  costOfLivingNode,
  povertyRateNode,
  economicFreedomNode,
  // Per-state confidence drivers (approval-excluded): consumer → margins,
  // investor → HQ corp valuation. Both mean-revert; crises move them.
  consumerConfidenceNode,
  investorConfidenceNode,
  // Dynamic fiscal-growth factors: wageGrowth reads off medianIncome + lagged
  // inflation; tradeGrowth off tariff/foreign-tax/FTA/forex/mfg. Both compound
  // their tax base per turn (fiscalBaseGrowth phase).
  wageGrowthNode,
  tradeGrowthNode,
];
