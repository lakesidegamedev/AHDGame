import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { RepresentingUnionEffects } from "@/lib/unions/unionLookups";

/**
 * Labour is an explicit cost that can move with a wage slider, automation,
 * unions, and minimum wage, without changing baseline outcomes.
 *
 * Baseline invariance: labor is carved OUT of the sector's existing
 * maintenance (which already implicitly includes it), never added on top. At
 * `wageLevel === 1` with no union premium and no minimum-wage floor, total
 * maintenance and profit match pre-labour behavior for ANY labor share; only
 * deviations move the economy.
 *
 * Labor is decomposed as workers × wage-per-worker: high-skill sectors get a
 * high implied wage for few workers, low-skill sectors a low wage for many.
 * Minimum wage (a floor on wage-per-worker) and the UI (implied wage vs state
 * median income) act on this decomposition.
 */

/** Per-turn labour context threaded into sector profit calculations. */
export interface LabourContext {
  /** Labor is an explicit cost. */
  wagesEnabled: boolean;
  /**
   * Minimum-wage Kaitz ratio (min wage ÷ median wage) per country. Absent/0 ⇒
   * no minimum wage. Populated from legislation; floors low-pay sectors' labor.
   */
  minWageRatioByCountry?: ReadonlyMap<string, number>;
  /**
   * Per-state statutory minimum-wage Kaitz ratio (from state L04 lever or
   * StateBudget.minimumWageKaitzRatio). Effective state floor is max(federal, state).
   */
  minWageRatioByState?: ReadonlyMap<string, number>;
  /**
   * Gates the NPC unionization metric (`unionization.ts`) and strikes
   * (`strikes.ts`).
   */
  unionsEnabled?: boolean;
  /**
   * Gates union-law bias (`unionLawBiasByCountry` / `unionLawBiasByState` below)
   * feeding `unionizationDriftTarget()`/strike thresholds, and union-busting
   * (`src/lib/labour/unionBusting.ts`).
   */
  fullEnabled?: boolean;
  /**
   * v3 Phase 7b: per-country union-law bias (-50 right-to-work .. +50
   * collective-bargaining), set by an enacted `UnionLawProvision` bill or L58 lever.
   * Absent/0 ⇒ neutral/no law. See `buildUnionLawBiasByCountry` below and
   * `src/lib/labour/unionLaws.ts`.
   */
  unionLawBiasByCountry?: ReadonlyMap<string, number>;
  /**
   * Per-state union-law bias (-50 right-to-work .. +50 collective-bargaining),
   * set by state L58 lever or StateBudget.unionLawBias.
   */
  unionLawBiasByState?: ReadonlyMap<string, number>;
  /**
   * Union dues v1: every union's approval + active services, keyed by union
   * `_id` (string), see `buildUnionEffectsById` in
   * `src/lib/unions/unionLookups.ts`. The caller resolves a sector's
   * representing union via `CorporateSector.representingUnionId` and looks it
   * up here; a sector with no representing union gets nothing from this map,
   * so Phase 5's NPC drift is unaffected for it. Feeds
   * `unionizationDriftTarget()`'s `representingUnionApproval` input alongside
   * `unionLawBiasByCountry`, and the strike trigger's softening term.
   */
  unionsById?: ReadonlyMap<string, RepresentingUnionEffects>;
  /**
   * Release 1.1 collective agreements, keyed by CorporateSector id. The turn
   * uses the highest active floor when defensive legacy data overlaps.
   */
  collectiveAgreementWageFloorBySectorId?: ReadonlyMap<string, number>;
  /** Non-wage collective agreement labor-cost multiplier per covered sector (1.0 standard). */
  collectiveAgreementPackageLaborCostMultiplierBySectorId?: ReadonlyMap<string, number>;
  /** Non-wage collective agreement productivity multiplier per covered sector (1.0 standard). */
  collectiveAgreementPackageProductivityMultiplierBySectorId?: ReadonlyMap<string, number>;
  /** Non-wage collective agreement morale delta per covered sector (0 standard). */
  collectiveAgreementPackageMoraleDeltaBySectorId?: ReadonlyMap<string, number>;
  /** CorporateSector ids covered by an active no-strike term this turn. */
  noStrikeProtectedSectorIds?: ReadonlySet<string>;
  /** Output factors from active employer-scoped industrial action. */
  industrialActionOutputFactorBySectorId?: ReadonlyMap<string, number>;
  /**
   * Union ban (player suggestion #93): countries whose `FederalBudget` has
   * `unionsBanned: true` (an enacted union-ban law). Read at the `unions`
   * tier and above: while banned, a country's sectors decay unionization
   * toward underground cell strength, skip the union wage premium, and
   * can't trigger strikes (active ones force-resolve). See
   * `buildUnionsBannedByCountry` below and `src/lib/labour/unionLaws.ts`.
   */
  unionsBannedByCountry?: ReadonlySet<string>;
  /** Strongest clandestine cell per banned country and industry. No legal union powers follow from it. */
  undergroundStrengthByCountrySector?: ReadonlyMap<string, number>;
  /** Aggregated per-country mechanical law levers (workweek, family leave, gig rules). */
  lawLeversByCountry?: ReadonlyMap<
    string,
    Partial<import("@/lib/resetLegislation/rules/lawLevers").LawLevers>
  >;
  /** Aggregated per-state mechanical law levers (workweek, family leave, gig rules). */
  lawLeversByState?: ReadonlyMap<
    string,
    Partial<import("@/lib/resetLegislation/rules/lawLevers").LawLevers>
  >;
}

/** Inert context, labor folded into maintenance exactly as before the system. */
export const LABOUR_DISABLED: LabourContext = {
  wagesEnabled: false,
  unionsEnabled: false,
  fullEnabled: false,
};

/**
 * Maximum minimum-wage Kaitz ratio. Real-world minimum-to-median ratios top out
 * around 0.6, 0.7; we allow a little headroom but cap at 1.0 (a floor at the
 * median itself), beyond which the floor would lift above-median sectors too.
 */
export const MIN_WAGE_KAITZ_MAX = 1.0;

/** Clamp a requested Kaitz ratio into [0, MIN_WAGE_KAITZ_MAX]; non-finite → 0. */
export function clampKaitzRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MIN_WAGE_KAITZ_MAX, Math.max(0, value));
}

/** Effective statutory Kaitz floor for a sector: max(federal, state). */
export function effectiveMinWageKaitz(
  countryKaitz: number | null | undefined,
  stateKaitz?: number | null
): number {
  return Math.max(clampKaitzRatio(countryKaitz ?? 0), clampKaitzRatio(stateKaitz ?? 0));
}

/** Combined federal and state union-law bias, clamped to [-50, 50]. */
export function effectiveUnionLawBias(
  countryBias: number | null | undefined,
  stateBias?: number | null
): number {
  const fed = typeof countryBias === "number" && Number.isFinite(countryBias) ? countryBias : 0;
  const state = typeof stateBias === "number" && Number.isFinite(stateBias) ? stateBias : 0;
  return Math.max(-50, Math.min(50, fed + state * 0.6));
}

/**
 * Build the per-country minimum-wage Kaitz map the turn passes in the
 * LabourContext, from the federal budgets. Only countries with a positive ratio
 * are included (absent ⇒ no floor).
 */
export function buildMinWageRatioByCountry(
  budgets: ReadonlyArray<{ countryId?: string | null; minimumWageKaitzRatio?: number | null }>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of budgets) {
    const ratio = clampKaitzRatio(b.minimumWageKaitzRatio ?? 0);
    if (b.countryId && ratio > 0) out.set(b.countryId, ratio);
  }
  return out;
}

/**
 * Build the per-country union-law bias map the turn passes in the
 * LabourContext, from the federal budgets (direct bill field plus L58 lever).
 * Only countries with a non-zero bias are included (absent ⇒ neutral).
 */
export function buildUnionLawBiasByCountry(
  budgets: ReadonlyArray<{
    countryId?: string | null;
    unionLawBias?: number | null;
    lawLevers?: { unionLawBias?: number | null } | null;
  }>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of budgets) {
    if (!b.countryId) continue;
    const direct =
      typeof b.unionLawBias === "number" && Number.isFinite(b.unionLawBias) ? b.unionLawBias : 0;
    const lever =
      typeof b.lawLevers?.unionLawBias === "number" && Number.isFinite(b.lawLevers.unionLawBias)
        ? b.lawLevers.unionLawBias
        : 0;
    const combined = Math.max(-50, Math.min(50, direct + lever));
    if (combined !== 0) {
      out.set(b.countryId, combined);
    }
  }
  return out;
}

/**
 * Build the set of countries under an enacted union ban, from the federal
 * budgets: the ban analog of `buildUnionLawBiasByCountry` above. Only banned
 * countries are included (absent ⇒ unions legal).
 */
export function buildUnionsBannedByCountry(
  budgets: ReadonlyArray<{ countryId?: string | null; unionsBanned?: boolean | null }>
): Set<string> {
  const out = new Set<string>();
  for (const b of budgets) {
    if (b.countryId && b.unionsBanned === true) out.add(b.countryId);
  }
  return out;
}

/**
 * CEO-set wage-level slider bounds. 1.0 is the profit-invariant baseline; below
 * it cuts wages (higher profit now, fuels unionization/strikes later), above it
 * pays up (lower profit now, buys labor peace + local goodwill later).
 */
export const WAGE_LEVEL_MIN = 0.8;
export const WAGE_LEVEL_MAX = 1.5;
export const WAGE_LEVEL_DEFAULT = 1.0;

/** Clamp a requested wage level into [WAGE_LEVEL_MIN, WAGE_LEVEL_MAX]; non-finite → default. */
export function clampWageLevel(value: number): number {
  if (!Number.isFinite(value)) return WAGE_LEVEL_DEFAULT;
  return Math.min(WAGE_LEVEL_MAX, Math.max(WAGE_LEVEL_MIN, value));
}

/**
 * Baseline labor share of revenue by sector. Combined with worker count (which
 * falls as skill rises), this yields realistic wage-per-worker spreads. Under
 * explicit plant costs labour is billed on top of inputs, so these values set
 * each sector's base margin directly; the ceiling is the 1991 starter-plant
 * cushion in `openingPlantScenario`. Under legacy cost modes labour is carved
 * from maintenance and only affects the wage lever's bite.
 */
export const SECTOR_LABOR_INTENSITY: Record<OperatingSectorType, number> = {
  technology: 0.35,
  healthcare: 0.277,
  media: 0.28,
  construction: 0.264,
  financial: 0.325,
  defense: 0.24,
  retail: 0.191,
  telecommunications: 0.2,
  manufacturing: 0.159,
  logistics: 0.18,
  agriculture: 0.16,
  chemical_industries: 0.15,
  energy: 0.1,
  extraction: 0.12,
  real_estate: 0.191,
};

/** Fallback labor share when a sector type isn't in the table. */
export const LABOUR_DEFAULT_LABOR_SHARE = 0.2;

/**
 * Era multiplier on labor share, older eras were more labor-intensive across
 * the board (less automation). Applied on top of the per-sector intensity.
 * Ordered high→low year; first `year >= minYear` wins. Profit-invariant at
 * baseline, so calibrate era-by-era alongside seed completion.
 */
const ERA_LABOR_MULTIPLIER: ReadonlyArray<{ minYear: number; mult: number }> = [
  { minYear: 2007, mult: 1.0 },
  { minYear: 1991, mult: 1.1 },
  { minYear: 1953, mult: 1.25 },
];

export function eraLaborMultiplier(year?: number | null): number {
  if (typeof year === "number" && Number.isFinite(year)) {
    for (const tier of ERA_LABOR_MULTIPLIER) {
      if (year >= tier.minYear) return tier.mult;
    }
    return 1.35; // pre-1953 (most labor-intensive)
  }
  return 1.0;
}

/**
 * Resolve a sector's baseline labor share of revenue for the active era.
 * `laborShare0 = sectorIntensity × eraMultiplier`.
 */
export function getSectorLaborShare(
  sectorType: OperatingSectorType | string,
  year?: number | null
): number {
  const intensity =
    SECTOR_LABOR_INTENSITY[sectorType as OperatingSectorType] ?? LABOUR_DEFAULT_LABOR_SHARE;
  return intensity * eraLaborMultiplier(year);
}

/**
 * Per-sector relative WAGE LEVEL (pay per worker), centered near 1.0. This is
 * deliberately SEPARATE from labor intensity (share of revenue): a sector can be
 * labor-intensive yet low-paid (retail, agriculture, many low-skill workers) or
 * capital-light yet high-paid (technology, finance, few skilled workers).
 * Decoupling the two is what lets minimum wage bite the genuinely low-paid
 * sectors instead of merely the capital-intensive ones.
 *
 * Pay level drives (a) which sectors a minimum wage floors and (b) the displayed
 * wage-per-worker. It does NOT change a sector's total labor cost on its own,
 * cost is intensity × revenue (see getSectorLaborShare) and stays invariant.
 */
export const SECTOR_WAGE_LEVEL: Record<OperatingSectorType, number> = {
  technology: 1.8,
  financial: 1.7,
  healthcare: 1.3,
  defense: 1.3,
  energy: 1.2,
  chemical_industries: 1.2,
  telecommunications: 1.2,
  extraction: 1.1,
  media: 1.1,
  manufacturing: 0.95,
  construction: 0.9,
  real_estate: 0.9,
  logistics: 0.8,
  retail: 0.6,
  agriculture: 0.55,
};

/** Median pay level across sectors, the denominator for the Kaitz minimum-wage ratio. */
export const MEDIAN_SECTOR_WAGE_LEVEL = (() => {
  const vals = Object.values(SECTOR_WAGE_LEVEL).sort((a, b) => a - b);
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
})();

/** Pay level for a sector type, falling back to the median for unknown types. */
export function sectorWageLevel(sectorType: OperatingSectorType | string): number {
  return SECTOR_WAGE_LEVEL[sectorType as OperatingSectorType] ?? MEDIAN_SECTOR_WAGE_LEVEL;
}

/** Kaitz threshold above which entry-tier wage compression begins ramping smoothly. */
export const MIN_WAGE_COMPRESSION_KAITZ_START = 0.3;
/** Multiple of the statutory floor below which entry-tier wage compression applies. */
export const MIN_WAGE_COMPRESSION_HEADROOM = 1.6;
/** Maximum smooth entry-tier compression lift at full ramp near the statutory floor. */
export const MIN_WAGE_COMPRESSION_MAX_LIFT = 0.14;

/**
 * Minimum-wage floor as a cost MULTIPLIER, using the Kaitz index (minimum wage
 * as a fraction of the median wage).
 *
 * - Direct floor: any sector paying below `floor = kaitzRatio × median` lifts to
 *   `floor / wage`.
 * - Smooth entry-tier wage compression: above Kaitz 0.30, sectors paying below
 *   `1.6 × floor` experience a continuous quadratic spillover lift as entry tiers
 *   compress upward, while high-pay sectors at or above `1.6 × floor` stay at 1.
 *
 * `kaitzRatio` 0 (or unset) ⇒ no minimum wage ⇒ always 1.
 */
export function minWageFloorMultiplier(
  sectorType: OperatingSectorType | string,
  kaitzRatio: number
): number {
  const kaitz = clampKaitzRatio(kaitzRatio);
  if (!(kaitz > 0)) return 1;
  const wage = sectorWageLevel(sectorType);
  const floor = kaitz * MEDIAN_SECTOR_WAGE_LEVEL;
  const directFloor = wage < floor ? floor / wage : 1;
  if (kaitz <= MIN_WAGE_COMPRESSION_KAITZ_START || wage >= floor * MIN_WAGE_COMPRESSION_HEADROOM) {
    return directFloor;
  }
  const kaitzScale = Math.min(1, (kaitz - MIN_WAGE_COMPRESSION_KAITZ_START) / 0.2);
  const proximity = Math.min(
    1,
    Math.max(
      0,
      (floor * MIN_WAGE_COMPRESSION_HEADROOM - wage) / (floor * (MIN_WAGE_COMPRESSION_HEADROOM - 1))
    )
  );
  const compressionMultiplier =
    1 + MIN_WAGE_COMPRESSION_MAX_LIFT * kaitzScale * proximity * proximity;
  return Math.max(directFloor, compressionMultiplier);
}

export interface SectorLaborCostResult {
  /** Labor slice carved out of gross maintenance at baseline (multiplier 1). */
  baselineLaborCost: number;
  /** Actual labor cost = baselineLaborCost × wageMultiplier. */
  laborCost: number;
  /** Maintenance excluding the baseline labor slice (non-labor operating cost). */
  maintenanceNonLabor: number;
  /** Total maintenance to substitute for gross (non-labor + actual labor). */
  maintenance: number;
}

/**
 * Split a sector's gross maintenance into non-labor cost + an explicit labor
 * cost, scaling labor by a single combined multiplier (wage slider × union
 * premium × minimum-wage floor × automation, assembled by the caller).
 *
 * Invariant: with `wageMultiplier === 1`, `result.maintenance ===
 * grossMaintenance` for any inputs, labor is carved OUT of existing
 * maintenance, never added on top, so baseline profit is unchanged.
 */
export function computeSectorLaborCost(params: {
  hourlyRevenue: number;
  grossMaintenance: number;
  laborShare0: number;
  wageMultiplier: number;
}): SectorLaborCostResult {
  const { hourlyRevenue, grossMaintenance, laborShare0, wageMultiplier } = params;
  // Never carve out more than the maintenance that exists (keeps non-labor ≥ 0
  // even for implausibly high labor shares or thin-margin sectors).
  const baselineLaborCost = Math.max(0, Math.min(grossMaintenance, laborShare0 * hourlyRevenue));
  const laborCost = baselineLaborCost * wageMultiplier;
  const maintenanceNonLabor = grossMaintenance - baselineLaborCost;
  return {
    baselineLaborCost,
    laborCost,
    maintenanceNonLabor,
    maintenance: maintenanceNonLabor + laborCost,
  };
}

/**
 * Per-state labour wage index (v2): the worker-weighted average of the labour
 * system's wage multiplier (wageLevel × minimum-wage floor) across a state's
 * sectors. The per-sector pay structure cancels, so the index isolates *what the
 * labour system changed*: 1.0 = baseline (no slider moves, no binding floor),
 * >1 = wages pushed up, <1 = cut. The macro coupling reads this to move
 * economic.medianIncome. Streamed during
 * the corp turn's sector loop, one accumulator per state.
 */
export interface WageIndexAccumulator {
  /** Σ workers × wageLevel × floorMultiplier */
  weighted: number;
  /** Σ workers */
  workers: number;
}

export function makeWageIndexAccumulator(): WageIndexAccumulator {
  return { weighted: 0, workers: 0 };
}

export function accumulateWageIndex(
  acc: WageIndexAccumulator,
  workers: number,
  wageLevel: number,
  floorMultiplier: number
): void {
  const w = Math.max(0, workers);
  acc.weighted += w * wageLevel * floorMultiplier;
  acc.workers += w;
}

/** Worker-weighted average wage multiplier; 1.0 (baseline) when a state has no workers. */
export function resolveWageIndex(acc: WageIndexAccumulator): number {
  return acc.workers > 0 ? acc.weighted / acc.workers : 1;
}

/**
 * v2-3b per-state automation index: the worker-weighted average of each
 * sector's tech-driven `laborCostMultiplier` (1.0 = no automation tech, down
 * to `1 − TECH_LABOR_REDUCTION_CAP` at full automation). Deliberately a
 * SEPARATE accumulator from `WageIndexAccumulator`, `accumulateWageIndex`'s
 * exclusion of automation (it cuts headcount, not pay) is load-bearing for
 * v2-2/v2-3a's parity guarantees, so automation gets its own signal here
 * instead of folding into the wage one.
 */
export interface AutomationIndexAccumulator {
  /** Σ workers × laborCostMultiplier */
  weighted: number;
  /** Σ workers */
  workers: number;
}

export function makeAutomationIndexAccumulator(): AutomationIndexAccumulator {
  return { weighted: 0, workers: 0 };
}

export function accumulateAutomationIndex(
  acc: AutomationIndexAccumulator,
  workers: number,
  laborCostMultiplier: number
): void {
  const w = Math.max(0, workers);
  acc.weighted += w * laborCostMultiplier;
  acc.workers += w;
}

/** Worker-weighted average automation multiplier; 1.0 (no automation) when a state has no workers. */
export function resolveAutomationIndex(acc: AutomationIndexAccumulator): number {
  return acc.workers > 0 ? acc.weighted / acc.workers : 1;
}

/**
 * v2-2 income coupling: a CHANGE in the
 * per-state `labourWageIndex` (not its level, `medianIncome` compounds a
 * growth rate every turn, so a level term would grow income forever) feeds a
 * one-time wage-growth impulse into `medianIncomeNode`. `delta` is supplied
 * by the caller as `wageIndex − prevWageIndex` (the corp turn captures the
 * prior value before overwriting it). Δ 0 or non-finite ⇒ 0 (parity).
 */
export const LABOUR_WAGE_PASSTHROUGH = 0.5;
export function labourWageIncomePassthrough(delta: number): number {
  if (!Number.isFinite(delta)) return 0;
  return delta * 100 * LABOUR_WAGE_PASSTHROUGH;
}

/**
 * Wage term coupled into `unemploymentNode`.
 *
 * Uses a CHANGE in `labourWageIndex` (a one-time bump), not a level: the
 * unemployment rate is carried forward turn to turn, so a sustained
 * additive offset would march it to its bound and pin there.
 * Explicitly capped per turn for damping.
 */
export const LABOUR_UNEMPLOYMENT_WAGE_K = 1.5; // pp of unemployment per 1.0 index-point Δ
export const LABOUR_UNEMPLOYMENT_WAGE_CAP_PP = 1.5;
export function labourUnemploymentWagePressure(delta: number): number {
  if (!Number.isFinite(delta)) return 0;
  const pp = delta * LABOUR_UNEMPLOYMENT_WAGE_K;
  return Math.max(-LABOUR_UNEMPLOYMENT_WAGE_CAP_PP, Math.min(LABOUR_UNEMPLOYMENT_WAGE_CAP_PP, pp));
}

/**
 * Automation term: a DROP in `automationIndex` (lower = more automated,
 * 1.0 = none, toward `1 - TECH_LABOR_REDUCTION_CAP`) RAISES unemployment,
 * so sign is inverted relative to the wage term. One-time bump per state,
 * summed with the wage term.
 *
 * Coefficient is an independent knob from `LABOUR_UNEMPLOYMENT_WAGE_K`:
 * automation is a one-sided corp investment with no offsetting worker income,
 * so "fewer jobs" reads as a more direct structural effect than wage
 * elasticity. Typical single-tech unlock deltas stay well under the cap;
 * only an implausible jump from no automation to the
 * `TECH_LABOR_REDUCTION_CAP` ceiling hits it.
 */
export const LABOUR_UNEMPLOYMENT_AUTOMATION_K = 2.5; // pp of unemployment per 1.0 index-point Δ
export const LABOUR_UNEMPLOYMENT_AUTOMATION_CAP_PP = 1.5;
export function labourUnemploymentAutomationPressure(delta: number): number {
  if (!Number.isFinite(delta) || delta === 0) return 0;
  const pp = -delta * LABOUR_UNEMPLOYMENT_AUTOMATION_K;
  return Math.max(
    -LABOUR_UNEMPLOYMENT_AUTOMATION_CAP_PP,
    Math.min(LABOUR_UNEMPLOYMENT_AUTOMATION_CAP_PP, pp)
  );
}

/**
 * v2 migration coupling: a region whose
 * labour system has pushed wages above baseline attracts more migrants, below
 * baseline fewer. Bounded so it can only modulate the (v0) output-gap pull, not
 * dominate it. At the baseline index (1.0) the factor is exactly 1.0 (parity).
 */
const LABOUR_MIGRATION_WAGE_K = 0.5;
export function labourMigrationWageFactor(wageIndex: number): number {
  const idx = Number.isFinite(wageIndex) ? wageIndex : 1;
  const f = 1 + (idx - 1) * LABOUR_MIGRATION_WAGE_K;
  return Math.max(0.7, Math.min(1.3, f));
}
