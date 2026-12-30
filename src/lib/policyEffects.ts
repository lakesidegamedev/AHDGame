import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/**
 * Policy Effects Processing Module
 *
 * Processes active policies for states and applies their effects to state
 * metrics using exponential decay toward target values.
 *
 * KEY DESIGN DECISIONS:
 *
 * 1. Federal multiplier (country-aware): US federal policies apply at 1/50
 *    strength per state; UK national policies at 1/12 per region. Sum of
 *    per-region effects equals the intended national total.
 *
 * 2. Exponential decay toward target: policies move metrics toward a target
 *    with exponential decay rather than flat deltas (smooth asymptotic
 *    change, not step functions).
 *
 * 3. Per-turn additive effects: policyOptions[].metricEffects apply direct
 *    additive changes each active turn. Scaled for ~10-year full reversal:
 *    extreme \u2248 \u00b10.06/turn, center = 0.
 *
 * 4. Natural metric decay: metrics decay toward baseline at 0.25%/turn
 *    when no active policy pushes them.
 */

import type { Db } from "mongodb";
import type { StatePolicy, StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { MetricCategoryId, StateMetricValue } from "@/lib/db/types/stateMetrics";
import type {
  LegislationType,
  EffectTargetWeighted,
  PolicyOptionMetricEffect,
} from "@/lib/db/types/legislation";

import {
  getFederalMultiplier,
  applyPolicyDecay,
  calculatePolicyContribution,
  applyHalfLifeDecay,
  effectiveIntensity,
  metricRangeScale,
  nationalDecayScope,
} from "@shared/constants/formulas";
import { optionIntensity } from "@/lib/legislature/optionIntensity";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { metricCategories, getMetricDefinition } from "@/lib/constants/metricDefinitions";
import { MIRROR_CONTROLLED_METRIC_IDS } from "@/lib/metricEngine/fiscalMirror";
import { DRIFT_OWNED_METRICS } from "@/lib/constants/devolution";
import { POLITICAL_METRIC_COUNTRY_IDS } from "@/lib/politicalMetrics/types";
import { ALL_BOARD_COUNTRY_IDS } from "@/lib/politicalMetrics/seeds/nonPlayableBoardsSchema";
import { isMetricActive, getEraBand } from "@/lib/era/metricCatalog";
import { resolveGameYear } from "@/lib/era/era";
import { findMergedRegionMetrics, findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import {
  loadDepartmentDeliveryMultipliersByCountry,
  loadRegionalDeliveryMultipliersByRegion,
} from "@/lib/governmentFinance/deliveryMultipliers";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { clampMetricEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import { RESET_V2_COUNTRIES } from "@/lib/resetVersions/rules";
import { incomeTaxEffectOptionId } from "@/lib/budget/rules/incomeTaxPolicy";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";
import { logger } from "@/lib/observability/logger";

/**
 * Map of legislation type IDs to their documents
 */
export type LegislationTypeMap = Map<string, LegislationType>;

/**
 * Represents an active policy with its scope multiplier
 */
export interface ActivePolicy extends StatePolicy {
  scopeMultiplier: number;
  /** Delivered share for outcome effects. Absent preserves the legacy path. */
  deliveryMultiplier?: number;
}

export function resolvePolicyDeliveryMultiplier(
  policy: StatePolicy,
  legTypeMap: LegislationTypeMap,
  multipliers: ReadonlyMap<string, number> | undefined
): number {
  const delivered = multipliers?.get(policy.legislationTypeId);
  if (delivered !== undefined) return clampMetricEffectStrength(delivered);
  const type = legTypeMap.get(policy.legislationTypeId);
  const option =
    type?.policyOptions?.find((candidate) => candidate.id === policy.policyOptionId) ??
    (typeof policy.policyOptionIndex === "number"
      ? type?.policyOptions?.[policy.policyOptionIndex]
      : undefined);
  return option?.implementation ? 0 : 1;
}

/**
 * Get all active policies for a state, including federal policies
 * @param db - MongoDB database instance
 * @param stateId - The state ID (e.g., "CA", "TX")
 * @returns Array of active policies with scope multipliers
 */
export async function getActivePoliciesForState(
  db: Db,
  stateId: string,
  countryId: string = "US"
): Promise<ActivePolicy[]> {
  const statePolicies = statePoliciesCollection(db);

  // Get state-specific policies
  const statePoliciesArray = await statePolicies.find({ stateId }).toArray();

  // Get the appropriate national-scope policies based on country
  const nationalScopeId = getNationalDocId(
    countryId as import("@/lib/constants/countries").CountryId
  );
  const nationalPoliciesArray = await statePolicies.find({ stateId: nationalScopeId }).toArray();

  // Add scope multipliers
  const stateWithMultiplier: ActivePolicy[] = statePoliciesArray.map((policy) => ({
    ...policy,
    scopeMultiplier: 1.0,
  }));

  const nationalWithMultiplier: ActivePolicy[] = nationalPoliciesArray.map((policy) => ({
    ...policy,
    scopeMultiplier: getFederalMultiplier(countryId),
  }));

  return [...stateWithMultiplier, ...nationalWithMultiplier];
}

/**
 * Get the baseline value for a specific metric in a state from a pre-fetched baseline document
 * @param baselineDoc - The pre-fetched baseline document (or null if not found)
 * @param categoryId - The metric category (e.g., "economic")
 * @param metricId - The metric ID (e.g., "unemploymentRate")
 * @returns The baseline value (defaults to 50 if not found)
 */
function getMetricBaselineFromDoc(
  baselineDoc: StateMetricBaseline | null,
  categoryId: MetricCategoryId,
  metricId: string
): number {
  const value = baselineDoc?.baselines?.[categoryId]?.[metricId];
  if (value === undefined || value === null) {
    return 50; // Default baseline
  }

  return value;
}

/**
 * Calculate the target value for a metric based on active policies
 * @param baselineDoc - Pre-fetched baseline document for the state
 * @param categoryId - The metric category
 * @param metricId - The metric ID
 * @param policies - Array of active policies
 * @param legTypeMap - Pre-fetched map of legislation type IDs to documents
 * @param currentTurn - Current game turn (for time-based effect decay)
 * @returns The calculated target value
 */
export function calculateMetricTarget(
  baselineDoc: StateMetricBaseline | null,
  categoryId: MetricCategoryId,
  metricId: string,
  policies: ActivePolicy[],
  legTypeMap: LegislationTypeMap,
  currentTurn: number = 0,
  currentValue?: number,
  countryId?: string,
  eraYear: number | null = null
): number {
  // Get metric definition to determine if higher is better and the value range.
  const metricDef = getMetricDefinition(categoryId, metricId);

  // Use currentValue as the effective baseline only for large-range metrics
  // (maxValue > 100, e.g. educationSpending ~$13,500, testPerformance up to 150).
  // The seeded stateBaselines for these metrics are 40-60 placeholders — using them
  // would pull large absolute values DOWN toward 50, inverting bill effects.
  // For percentage/index metrics (maxValue ≤ 100, e.g. publicTrust, transparency),
  // the seeded baseline is a meaningful anchor and should be respected.
  const useCurrentValueAsBaseline =
    currentValue !== undefined && (metricDef?.maxValue ?? 100) > 100;
  let baseline = useCurrentValueAsBaseline
    ? currentValue
    : getMetricBaselineFromDoc(baselineDoc, categoryId, metricId);
  const isHigherBetter = metricDef?.isHigherBetter ?? true;
  // Era-aware resting baseline: a WINDOWED metric whose frozen seed is out-of-era
  // (beyond its era-band worst at the live year) would otherwise rest at an
  // anachronistic pre-window level (e.g. a 1991 world's broadband seed of 0 in
  // 2010). Decay toward the era-band `best` so it settles at the era-normal.
  // Non-windowed metrics (getEraBand → null), in-band seeds, large-range metrics,
  // and flag-off (eraYear === null) are all untouched.
  // "Out of era" means the seed sits on the WRONG side of the band's worst bound;
  // a direction-blind comparison would drag good values on lower-is-better
  // metrics (e.g. povertyRate) toward the era best.
  if (eraYear != null && !useCurrentValueAsBaseline) {
    const band = getEraBand(metricId, countryId, eraYear);
    const outOfEra =
      band != null && (isHigherBetter ? baseline < band.worst : baseline > band.worst);
    if (outOfEra) {
      baseline = band.best;
    }
  }
  // Per-metric magnitude scale: policy effects are 0-100-index sized,
  // so a large-range metric (educationSpending ~£13k, capped at 10M) needs the contribution
  // scaled to its OPERATING value or the movement is imperceptible. `baseline` is that value
  // (currentValue for large metrics via useCurrentValueAsBaseline). Index metrics → 1.0.
  const rangeScale = metricRangeScale(
    metricDef?.minValue ?? 0,
    metricDef?.maxValue ?? 100,
    baseline
  );

  // Sum contributions from all policies
  let totalContribution = 0;

  for (const policy of policies) {
    // Look up the legislation type from pre-fetched map
    const legType = legTypeMap.get(policy.legislationTypeId);

    if (!legType) continue;

    // Graded intensity from the option ladder: "Maximum" beats "Moderate"
    // even on the same side. Falls back to the 3-valued effectDirection sign only when
    // the option can't be resolved. Center option → 0 → no-op (unchanged for neutral laws).
    const options = legType.policyOptions ?? [];
    const effectOptionId = incomeTaxEffectOptionId({
      legislationTypeId: policy.legislationTypeId,
      policyOptionId: policy.policyOptionId,
      policyOptionIndex: policy.policyOptionIndex,
      options,
    });
    const byId = options.findIndex((o) => o.id === effectOptionId);
    const optIdx =
      byId !== -1 ? byId : options.findIndex((o) => o.effectDirection === policy.effectDirection);
    const intensity =
      optIdx >= 0 ? optionIntensity(options, optIdx) : Math.sign(policy.effectDirection);
    const strength = effectiveIntensity(intensity) * 3; // calculatePolicyContribution normalizes /3
    // Normalized decay scope: national laws use a region-count-independent
    // multiplier so their decay effect is uniform across countries; state laws (scope 1)
    // are unchanged. The tick path (computeTickRates) keeps the per-country multiplier.
    const decayScope = nationalDecayScope(policy.scopeMultiplier);
    const deliveryMultiplier = clampMetricEffectStrength(policy.deliveryMultiplier ?? 1);

    // Check for weighted effect targets (preferred)
    if (legType.effectTargetsWeighted && legType.effectTargetsWeighted.length > 0) {
      // Find matching targets
      const matchingTargets = legType.effectTargetsWeighted.filter(
        (target: EffectTargetWeighted) =>
          target.metricCategoryId === categoryId && target.metricId === metricId
      );

      for (const target of matchingTargets) {
        let contribution =
          calculatePolicyContribution(strength, target.weight, decayScope, isHigherBetter) *
          rangeScale;

        // Apply time-based decay if this target has an adjustment half-life
        // This models economic adaptation: e.g., defense cuts initially hurt GDP but
        // the economy adjusts over time, reducing the negative effect
        if (target.adjustmentHalfLife && policy.enactedTurn !== undefined && currentTurn > 0) {
          const turnsElapsed = Math.max(0, currentTurn - policy.enactedTurn);
          const decayFactor = applyHalfLifeDecay(1, turnsElapsed, target.adjustmentHalfLife);
          contribution *= decayFactor;
        }

        totalContribution += contribution * deliveryMultiplier;
      }
    } else if (legType.effectTarget) {
      // Fallback to legacy single effect target
      if (
        legType.effectTarget.metricCategoryId === categoryId &&
        legType.effectTarget.metricId === metricId
      ) {
        // Legacy targets have implicit weight of 1.0
        const contribution =
          calculatePolicyContribution(strength, 1.0, decayScope, isHigherBetter) *
          rangeScale *
          deliveryMultiplier;
        totalContribution += contribution;
      }
    }
  }

  // Calculate target as baseline + total contribution
  const target = baseline + totalContribution;

  // Clamp to metric-specific bounds (default 0-100)
  const minVal = metricDef?.minValue ?? 0;
  const maxVal = metricDef?.maxValue ?? 100;
  return Math.max(minVal, Math.min(maxVal, target));
}

/**
 * Compute direct per-turn tick rates for all metrics from active policies' metricEffects.
 * Returns a nested map: { [categoryId]: { [metricId]: totalRatePerTurn } }
 * Used both for applying effects each turn and for tooltip display.
 */
export function computeTickRates(
  policies: ActivePolicy[],
  legTypeMap: LegislationTypeMap,
  countryId?: string,
  year: number | null = null
): Record<string, Record<string, number>> {
  const rates: Record<string, Record<string, number>> = {};

  for (const policy of policies) {
    const legType = legTypeMap.get(policy.legislationTypeId);
    if (!legType?.policyOptions?.length) continue;

    // Exact fiscal rates retain their original option's non-fiscal effects.
    const effectOptionId = incomeTaxEffectOptionId({
      legislationTypeId: policy.legislationTypeId,
      policyOptionId: policy.policyOptionId,
      policyOptionIndex: policy.policyOptionIndex,
      options: legType.policyOptions,
    });
    const policyOption =
      legType.policyOptions.find((opt) => opt.id === effectOptionId) ??
      legType.policyOptions.find((opt) => opt.effectDirection === policy.effectDirection);
    if (!policyOption?.metricEffects?.length) continue;

    for (const effect of policyOption.metricEffects as PolicyOptionMetricEffect[]) {
      const { category, metricId, ratePerTurn } = effect;
      // 📊 budget-sync chokepoint: computed fiscal metrics are owned by the budget
      // mirror — the policy layer never writes to them (also keeps them out of the
      // effect tooltips this map feeds).
      if (MIRROR_CONTROLLED_METRIC_IDS.has(metricId)) continue;
      // Era gate: a law cannot move a metric that does not exist yet. Null year
      // (flag off / legacy) ⇒ isMetricActive true ⇒ byte-identical behavior.
      if (!isMetricActive(metricId, countryId, year)) continue;
      if (!rates[category]) rates[category] = {};
      rates[category][metricId] =
        (rates[category][metricId] ?? 0) +
        ratePerTurn *
          policy.scopeMultiplier *
          clampMetricEffectStrength(policy.deliveryMultiplier ?? 1);
    }
  }

  return rates;
}

/**
 * Process all metrics for a state, applying exponential decay toward targets
 * @param db - MongoDB database instance
 * @param stateId - The state ID
 * @param federalPolicies - Pre-fetched federal policies with scope multipliers
 * @param legTypeMap - Pre-fetched map of legislation type IDs to documents
 * @param currentTurn - Current game turn (for time-based effect decay)
 */
export async function processStateMetrics(
  db: Db,
  stateId: string,
  federalPolicies: ActivePolicy[],
  legTypeMap: LegislationTypeMap,
  currentTurn: number = 0
): Promise<void> {
  return withTurnValueSettlement(
    db,
    "legacy-region-policy-metrics",
    currentTurn,
    (db) => applyStateMetricEffects(db, stateId, federalPolicies, legTypeMap, currentTurn),
    { sourceKey: `${stateId}:${currentTurn}` }
  );
}

async function applyStateMetricEffects(
  db: Db,
  stateId: string,
  federalPolicies: ActivePolicy[],
  legTypeMap: LegislationTypeMap,
  currentTurn: number
): Promise<void> {
  const statePoliciesCollectionHandle = statePoliciesCollection(db);
  const stateBaselinesCollectionHandle = stateBaselinesCollection(db);

  // Get state-specific policies (federal policies are passed in)
  const statePoliciesArray = await statePoliciesCollectionHandle.find({ stateId }).toArray();

  const stateWithMultiplier: ActivePolicy[] = statePoliciesArray.map((policy) => ({
    ...policy,
    scopeMultiplier: 1.0,
  }));

  // Combine state and federal policies
  const policies = [...stateWithMultiplier, ...federalPolicies];

  // Get current state metrics (SP5: merged two-store view) and baseline in parallel
  const [currentMetrics, baselineDoc] = await Promise.all([
    findMergedRegionMetrics(db, { _id: stateId }),
    stateBaselinesCollectionHandle.findOne({ _id: stateId }),
  ]);

  if (!currentMetrics) {
    logger.warn("policyEffects", `No metrics document found for state ${stateId}`);
    return;
  }

  // Build update object
  const updates: Record<string, number> = {};
  const MIN_CHANGE_THRESHOLD = 0.001;

  // Process each category and metric
  for (const category of metricCategories) {
    const categoryId = category.id as MetricCategoryId;
    const categoryData = currentMetrics[categoryId];

    if (!categoryData || typeof categoryData !== "object") continue;

    for (const metric of category.metrics) {
      const metricId = metric.id;
      if (
        currentMetrics.labourEmployment &&
        categoryId === "economic" &&
        metricId === "unemploymentRate"
      )
        continue;
      // 📊 budget-sync chokepoint: the computed fiscal metrics are a pure readout
      // owned by the budget mirror; the policy layer must not move them via
      // effectTarget/effectTargetsWeighted decay either.
      if (MIRROR_CONTROLLED_METRIC_IDS.has(metricId)) continue;
      const metricData = (categoryData as Record<string, StateMetricValue>)[metricId];

      if (!metricData || typeof metricData.value !== "number") continue;

      const currentValue = metricData.value;

      // Calculate target for this metric (now synchronous)
      const target = calculateMetricTarget(
        baselineDoc,
        categoryId,
        metricId,
        policies,
        legTypeMap,
        currentTurn,
        currentValue
      );

      // Apply exponential decay toward target
      const newValue = applyPolicyDecay(currentValue, target);

      // Clamp to metric-specific bounds (default 0-100)
      const metricDef = getMetricDefinition(categoryId, metricId);
      const minVal = metricDef?.minValue ?? 0;
      const maxVal = metricDef?.maxValue ?? 100;
      const clampedValue = Math.max(minVal, Math.min(maxVal, newValue));

      // Only update if change is significant
      if (Math.abs(clampedValue - currentValue) > MIN_CHANGE_THRESHOLD) {
        updates[`${categoryId}.${metricId}.value`] = clampedValue;
      }
    }
  }

  // Apply direct per-turn metric effects from policy options' metricEffects (additive)
  const tickRates = computeTickRates(policies, legTypeMap);
  for (const [category, metricRates] of Object.entries(tickRates)) {
    const categoryData = currentMetrics[category as MetricCategoryId];
    if (!categoryData || typeof categoryData !== "object") continue;

    for (const [metricId, rate] of Object.entries(metricRates)) {
      if (
        currentMetrics.labourEmployment &&
        category === "economic" &&
        metricId === "unemploymentRate"
      )
        continue;
      if (rate === 0) continue;
      const metricData = (categoryData as Record<string, StateMetricValue>)[metricId];
      if (!metricData || typeof metricData.value !== "number") continue;

      const metricDef = getMetricDefinition(category as MetricCategoryId, metricId);
      const minVal = metricDef?.minValue ?? 0;
      const maxVal = metricDef?.maxValue ?? 100;
      const key = `${category}.${metricId}.value`;
      // Base is either the already-decayed value or the current value
      const base = updates[key] ?? metricData.value;
      const newVal = Math.max(minVal, Math.min(maxVal, base + rate));
      if (Math.abs(newVal - metricData.value) > MIN_CHANGE_THRESHOLD) {
        updates[key] = newVal;
      }
    }
  }

  // Apply updates if any — SP5: route economic./population. paths to
  // macroMetrics, everything else to stateMetrics.
  if (Object.keys(updates).length > 0) {
    const now = new Date();
    const politicalSet: Record<string, unknown> = {};
    const macroSet: Record<string, unknown> = {};
    for (const [path, value] of Object.entries(updates)) {
      if (isMacroMetricPath(path)) macroSet[path] = value;
      else politicalSet[path] = value;
    }
    // Political paths are classified but not written: this loop only runs for a
    // country with no political board, and there is none. Kept as a classifier
    // so the macro/political boundary stays explicit here.
    const writes: Promise<unknown>[] = [];
    if (Object.keys(macroSet).length > 0) {
      writes.push(
        macroMetricsCollection(db).updateOne(
          { _id: stateId },
          { $set: { ...macroSet, lastUpdated: now } }
        )
      );
    }
    await Promise.all(writes);
  }
}

/**
 * Process policy effects for all states
 * @param db - MongoDB database instance
 */
export async function processStatePolicyEffects(
  db: Db,
  knownLegislationTypes?: readonly LegislationType[],
  turnNumber?: number
): Promise<void> {
  const turn =
    turnNumber ??
    (await gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }))
      ?.currentTurn ??
    0;
  return withTurnValueSettlement(db, "legacy-policy-metrics", turn, (db) =>
    applyStatePolicyEffects(db, knownLegislationTypes, turn)
  );
}

/**
 * Economic macro root metrics that live on `macroMetrics` (not `politicalMetrics`)
 * and have no derived RegistryNode of their own. Playable and board countries
 * still need enacted legislation (deregulation, R&D, small business, industrial
 * policy) to move these four roots without co-writing politicalMetrics.
 */
const PLAYABLE_MACRO_ROOT_METRICS = new Set<string>([
  "economic.regulatoryBurden",
  "economic.smallBusinessFormation",
  "economic.manufacturingCompetitiveness",
  "economic.rdIntensity",
]);

async function applyStatePolicyEffects(
  db: Db,
  knownLegislationTypes: readonly LegislationType[] | undefined,
  currentTurn: number
): Promise<void> {
  const gameStates = gameStateCollection(db);
  const gameStateProjection = { currentYear: 1, currentTurn: 1, startingYear: 1 };
  const boardCountryIds = new Set<string>([
    ...POLITICAL_METRIC_COUNTRY_IDS,
    ...ALL_BOARD_COUNTRY_IDS,
  ]);
  // Process both legacy regions (all macro metrics) and playable/board regions
  // (only PLAYABLE_MACRO_ROOT_METRICS) so economic root laws actually bite.
  const [
    gameState,
    start,
    states,
    allStatePolicies,
    allLegTypes,
    allStateMetrics,
    allStateBaselines,
  ] = await Promise.all([
    gameStates
      .findOne({ _id: "current" }, { projection: gameStateProjection })
      .then(
        (doc) => doc ?? gameStates.findOne({ _id: "main" }, { projection: gameStateProjection })
      ),
    resolveAppropriationsStartTurn(db),
    statesCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1 } })
      .toArray(),
    statePoliciesCollection(db)
      .find(
        {},
        {
          projection: {
            stateId: 1,
            legislationTypeId: 1,
            policyOptionId: 1,
            policyOptionIndex: 1,
            effectDirection: 1,
            enactedTurn: 1,
          },
        }
      )
      .toArray(),
    knownLegislationTypes
      ? Promise.resolve(knownLegislationTypes)
      : legislationTypesCollection(db)
          .find(
            {},
            {
              projection: {
                _id: 1,
                policyOptions: 1,
                effectTargetsWeighted: 1,
                effectTarget: 1,
              },
            }
          )
          .toArray(),
    // SP5: merged two-store view — economic/population inputs live on macroMetrics.
    findMergedRegionMetricsMany(db, {}),
    stateBaselinesCollection(db)
      .find({}, { projection: { _id: 1, baselines: 1 } })
      .toArray(),
  ]);

  // Era gate year (reuses the already-fetched gameState — no extra read). Null
  // when the flag is off, so every isMetricActive check below returns true.
  const eraYear = gameState ? resolveGameYear(gameState) : null;

  // Build legislation type map for O(1) lookups
  const legTypeMap: LegislationTypeMap = new Map();
  for (const legType of allLegTypes) {
    legTypeMap.set(legType._id, legType);
  }

  const supplyActive = start !== null && currentTurn >= start;
  const legacyFinanceStates = states.filter(
    (state) => supplyActive || (RESET_V2_COUNTRIES as readonly string[]).includes(state.countryId)
  );
  const legacyFinanceCountryIds = [...new Set(legacyFinanceStates.map((state) => state.countryId))];
  const [nationalDeliveryByCountry, regionalDeliveryByRegion] = await Promise.all([
    legacyFinanceCountryIds.length > 0
      ? loadDepartmentDeliveryMultipliersByCountry(db, currentTurn, true, legacyFinanceCountryIds)
      : Promise.resolve(new Map<string, Map<string, number>>()),
    legacyFinanceStates.length > 0
      ? loadRegionalDeliveryMultipliersByRegion(
          db,
          currentTurn,
          true,
          legacyFinanceStates.map((state) => String(state._id))
        )
      : Promise.resolve(new Map<string, Map<string, number>>()),
  ]);

  // Group policies by stateId
  const policiesByState = new Map<string, StatePolicy[]>();
  for (const policy of allStatePolicies) {
    const list = policiesByState.get(policy.stateId) ?? [];
    list.push(policy);
    policiesByState.set(policy.stateId, list);
  }

  const nationalPoliciesByCountry = new Map<string, ActivePolicy[]>();
  for (const countryId of new Set(states.map((state) => state.countryId ?? "US"))) {
    const scope = getNationalDocId(countryId);
    const nationalPolicies = scope ? (policiesByState.get(scope) ?? []) : [];
    nationalPoliciesByCountry.set(
      countryId,
      nationalPolicies.map((policy) => ({
        ...policy,
        scopeMultiplier: getFederalMultiplier(countryId),
        deliveryMultiplier: resolvePolicyDeliveryMultiplier(
          policy,
          legTypeMap,
          nationalDeliveryByCountry.get(countryId)
        ),
      }))
    );
  }

  // Build lookup maps for metrics and baselines
  const metricsMap = new Map(allStateMetrics.map((m) => [String(m._id), m]));
  const baselinesMap = new Map(allStateBaselines.map((b) => [String(b._id), b]));

  // Process all states in-memory, collect DB updates.
  const macroBulkOps: {
    updateOne: { filter: { _id: string }; update: { $set: Record<string, unknown> } };
  }[] = [];
  const MIN_CHANGE_THRESHOLD = 0.001;

  for (const state of states) {
    const nationalPolicies = nationalPoliciesByCountry.get(state.countryId ?? "US") ?? [];
    const statePoliciesArray = policiesByState.get(state._id) ?? [];
    const stateWithMultiplier: ActivePolicy[] = statePoliciesArray.map((p) => ({
      ...p,
      scopeMultiplier: 1.0,
      deliveryMultiplier: resolvePolicyDeliveryMultiplier(
        p,
        legTypeMap,
        regionalDeliveryByRegion.get(String(state._id))
      ),
    }));
    const policies = [...stateWithMultiplier, ...nationalPolicies];

    const currentMetrics = metricsMap.get(state._id);
    if (!currentMetrics) continue;

    const baselineDoc = baselinesMap.get(state._id) ?? null;
    const updates: Record<string, number> = {};

    const isBoardCountry = boardCountryIds.has(state.countryId);

    // Process each category and metric
    for (const category of metricCategories) {
      const categoryId = category.id as MetricCategoryId;
      const categoryData = currentMetrics[categoryId];
      if (!categoryData || typeof categoryData !== "object") continue;

      for (const metric of category.metrics) {
        if (isBoardCountry && !PLAYABLE_MACRO_ROOT_METRICS.has(`${categoryId}.${metric.id}`))
          continue;
        if (
          currentMetrics.labourEmployment &&
          categoryId === "economic" &&
          metric.id === "unemploymentRate"
        )
          continue;
        const metricId = metric.id;
        // Ownership chokepoint: metrics owned by a dedicated drift engine are
        // not decayed here — the policy layer co-writing them would fight the
        // drift engine to a standstill (the SCO/WAL independence-desire freeze).
        if (DRIFT_OWNED_METRICS.has(`${categoryId}.${metricId}`)) continue;
        const metricData = (categoryData as Record<string, StateMetricValue>)[metricId];
        if (!metricData || typeof metricData.value !== "number") continue;

        const currentValue = metricData.value;
        const target = calculateMetricTarget(
          baselineDoc,
          categoryId,
          metricId,
          policies,
          legTypeMap,
          currentTurn,
          currentValue,
          state.countryId,
          eraYear
        );
        const newValue = applyPolicyDecay(currentValue, target);
        const metricDef = getMetricDefinition(categoryId, metricId);
        const minVal = metricDef?.minValue ?? 0;
        const maxVal = metricDef?.maxValue ?? 100;
        const clampedValue = Math.max(minVal, Math.min(maxVal, newValue));

        if (Math.abs(clampedValue - currentValue) > MIN_CHANGE_THRESHOLD) {
          updates[`${categoryId}.${metricId}.value`] = clampedValue;
        }
      }
    }

    // Apply direct per-turn metric effects. Era-gated by (country, year) so a law
    // cannot tick a metric that does not exist yet; natural baseline decay above
    // is deliberately left intact (matches the metric catalog's "keep writing,
    // just hide" model). Null eraYear (flag off) ⇒ every metric active.
    const tickRates = computeTickRates(policies, legTypeMap, state.countryId, eraYear);
    for (const [category, metricRates] of Object.entries(tickRates)) {
      const categoryData = currentMetrics[category as MetricCategoryId];
      if (!categoryData || typeof categoryData !== "object") continue;

      for (const [metricId, rate] of Object.entries(metricRates)) {
        if (isBoardCountry && !PLAYABLE_MACRO_ROOT_METRICS.has(`${category}.${metricId}`)) continue;
        if (
          currentMetrics.labourEmployment &&
          category === "economic" &&
          metricId === "unemploymentRate"
        )
          continue;
        if (rate === 0) continue;
        // Ownership chokepoint (see decay loop above): never apply per-turn
        // policy tick rates to a drift-engine-owned metric.
        if (DRIFT_OWNED_METRICS.has(`${category}.${metricId}`)) continue;
        const metricData = (categoryData as Record<string, StateMetricValue>)[metricId];
        if (!metricData || typeof metricData.value !== "number") continue;

        const metricDef = getMetricDefinition(category as MetricCategoryId, metricId);
        const minVal = metricDef?.minValue ?? 0;
        const maxVal = metricDef?.maxValue ?? 100;
        const key = `${category}.${metricId}.value`;
        const base = updates[key] ?? metricData.value;
        const newVal = Math.max(minVal, Math.min(maxVal, base + rate));
        if (Math.abs(newVal - metricData.value) > MIN_CHANGE_THRESHOLD) {
          updates[key] = newVal;
        }
      }
    }

    if (Object.keys(updates).length > 0) {
      // Every update here is a MACRO path, structurally: both loops above skip
      // any metric absent from `currentMetrics`, and `currentMetrics` is the
      // merged region doc, which carries no political categories. The filter
      // stays as the guard rather than an assumption — a political path
      // reaching this point would mean the policy layer is trying to co-write
      // the board, which `processPoliticalMetricsDynamics` owns, and writing it
      // into the macro doc would corrupt that doc's shape rather than fail.
      const macroSet: Record<string, unknown> = {};
      for (const [path, value] of Object.entries(updates)) {
        if (isMacroMetricPath(path)) macroSet[path] = value;
      }
      if (Object.keys(macroSet).length > 0) {
        macroBulkOps.push({
          updateOne: {
            filter: { _id: state._id },
            update: { $set: { ...macroSet, lastUpdated: new Date() } },
          },
        });
      }
    }
  }

  // One bulkWrite instead of N individual updateOne calls
  if (macroBulkOps.length > 0) {
    await macroMetricsCollection(db).bulkWrite(macroBulkOps, { ordered: false });
  }
}
