import type { ConflictDoc } from "@/lib/db/types/conflict";
import { nationalCrisisApprovalSnapshot } from "@/lib/approval/nationalCrisisApproval";
import { prepareRegionalApprovalHistory } from "@/lib/approval/regionalHistory";
import { approvalRegionId, regionalApprovalId } from "@/lib/approval/rules/regionalIdentity";
import { buildApprovalBreakdown } from "@/lib/country/rules/approvalBreakdown";
import { withSessionDb, afterCommit, boundSession, unboundDb } from "@/lib/db/sessionDb";
import {
  adjustmentModifiers,
  unclampedApproval,
  regionalApprovalSnapshot,
} from "@/lib/approval/rules/adjustment";
/**
 * Government Approval Calculation
 *
 * Base: 50%. Each metric (vs national average) contributes:
 * - Above average (for "higher is better") or below average (for "lower is better") → positive
 * - Opposite → negative
 *
 * State approval: computed from state metrics vs national averages
 * National approval: population-weighted average of all state approvals
 */

import { metricApprovalContribution } from "@/lib/utils/approvalContributionRules";
import { regionalModifierBreakdown } from "@/lib/country/rules/regionalModifierBreakdown";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import type { GovernorAddress } from "@/lib/db/types/governorAddress";
import type { StateMetrics, MetricCategoryId } from "@/lib/db/types/stateMetrics";
import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import type { FederalBudget } from "@/lib/db/types/budget";
import { isDuplicateKeyError } from "@/lib/api/errors";
import type { GameState } from "@/lib/db/types/gameState";

import { enforcementApprovalModifier } from "@/lib/unions/enforcementCosts";
import { computePriceStabilityApprovalModifier } from "@/lib/country/rules/priceStabilityApproval";
import { getInflationTarget } from "@/lib/budget/inflation";
import type { StateApprovalHistory } from "@/lib/db/types/stateApproval";
import {
  type CountryId,
  getCountryConfig,
  getHeadOfGovernmentOfficeKey,
} from "@/lib/constants/countries";
import { actingAppointmentsEnabled } from "@/lib/cabinet/actingEligibility";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import { resolveCabinetRoster } from "@/lib/cabinet/rosterEra";
import { getGameStateCollection } from "@/lib/db/collections/gameState";

import { getHeadOfGovernmentReference } from "@/lib/api/headOfGovernmentReference";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import {
  ACTING_APPOINTMENT_PENALTY,
  PUBLIC_EXPECTATIONS_FULL_EFFECT,
  advanceHeadTenure,
  emptyCabinetSeatsModifier,
  publicExpectationsModifier,
  turnForDate,
  expectationsRampTurns,
} from "@/lib/country/rules/approvalHoneymoon";
import type { LeaderReference } from "@/lib/government/leaderReference";

import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { recordLeaderDeparture } from "@/lib/government/leaderLegacy";
import { logger } from "@/lib/observability/logger";
import {
  evaluateRegionalApprovalModifiers as evaluateModifiers,
  applyModifiers,
  type ActiveModifier,
} from "@/lib/utils/approvalModifiers";
import { electorateUnitsByRegion } from "@/lib/demographics/electorateWeights";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { eraYearContextFromGameState } from "@/lib/era/context";
import { isMetricActive } from "@/lib/era/metricCatalog";
import { getActiveNationalAddressModifier } from "@/lib/governorOffice/address/activeAddressModifiers";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { getActiveOrgStatementModifiersByCountry } from "@/lib/internationalOrganizations/jointStatement";
import {
  getActiveFairnessGapModifiers,
  type FairnessGapPreload,
} from "@/lib/redistricting/fairnessApproval";
import { computeWarApproval } from "@/lib/military/warApproval";
import { IS_HIGHER_BETTER } from "@/lib/utils/metricScoring";
import { axisAffinityFor, type AxisAffinity } from "@/lib/utils/metricAxisAffinity";
import type { StateDemographicGroup } from "@/lib/db/types/demographics";
import { appendApprovalTelemetry } from "@/lib/telemetry/longHorizon/telemetry";
import type { LongHorizonContext } from "@/lib/telemetry/longHorizon/telemetry";
// SP4: hybrid political approval for LAW_COUNTRY_IDS. Function-time-only cycle
// with this module (the provider imports BASE_APPROVAL) - safe by hoisting.
import {
  isPoliticalApprovalCountry,
  loadPoliticalApprovalBases,
  type PoliticalApprovalPreload,
} from "@/lib/politicalLegislation/politicalApprovalProvider";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { governorAddressesCollection } from "@/lib/db/repositories/governorAddresses";
import type { Document } from "mongodb";
import { stateApprovalHistoryCollection } from "@/lib/db/repositories/stateApprovalHistory";

/**
 * The cabinet's own drag on national approval, as modifiers.
 *
 * Two penalties: an empty cabinet, and each acting (unconfirmed) secretary in a
 * country whose government type requires legislative confirmation. Acting
 * appointments are the executive's escape hatch for a vacancy, and this is what
 * that escape hatch costs: cheap enough to use, dear enough that a president who
 * never bothers with confirmation votes pays for it.
 *
 * Returned as {@link ActiveModifier}s so they go through the one applyModifiers
 * call with everything else, keeping them visible in `activeNationalModifiers`.
 * Negatives are uncapped in applyModifiers. The acting penalty is a multiple of
 * 0.5 and the empty seats penalty is rounded to a tenth, so both land on the
 * tenth-of-a-point grid.
 *
 * The empty cabinet penalty scales with the share of seats left empty (see
 * {@link emptyCabinetSeatsModifier}): all vacant costs the full 7.5, a full
 * cabinet costs nothing.
 */
export function buildCabinetApprovalModifiers(
  cabinetMembers: Array<{ acting?: boolean; positionId?: string }>,
  countryId: CountryId,
  /**
   * Ids of the appointable seats the country has right now (era-active, head of
   * government seat excluded). Absent when the roster is unknown, which keeps the
   * old all-or-nothing empty cabinet penalty.
   */
  activeSeatIds?: ReadonlySet<string>
): ActiveModifier[] {
  const mods: ActiveModifier[] = [];

  // Acting secretaries hold their seat, so they count as seated here; the acting
  // penalty below is the separate cost of not having them confirmed.
  const seated = activeSeatIds
    ? cabinetMembers.filter((m) => m.positionId !== undefined && activeSeatIds.has(m.positionId))
        .length
    : cabinetMembers.length;
  const emptySeats = emptyCabinetSeatsModifier(seated, activeSeatIds?.size);
  if (emptySeats) mods.push(emptySeats);

  // Parliamentary and one-party systems fill cabinet posts directly, so there is
  // no confirmation gap for an acting appointment to bridge and nothing to charge.
  // Narrower than `supportsActingAppointments`, which is true for every
  // presidential country: NG is presidential but fills its cabinet directly, so
  // it would otherwise carry a penalty for a state it can never enter.
  if (actingAppointmentsEnabled(countryId)) {
    const actingCount = cabinetMembers.filter((m) => m.acting === true).length;
    if (actingCount > 0) {
      mods.push({
        id: "cabinet_acting",
        label: actingCount === 1 ? "1 acting secretary" : `${actingCount} acting secretaries`,
        effect: -(actingCount * ACTING_APPOINTMENT_PENALTY),
        marginEffect: 0,
      });
    }
  }

  return mods;
}

const CATEGORIES: MetricCategoryId[] = [
  "economic",
  "education",
  "healthcare",
  "infrastructure",
  "publicSafety",
  "environment",
  "social",
  "governance",
  "population",
  "mediaInformation",
];

// Per-metric "higher is better" direction comes from the metricDefinitions
// SSOT (via metricScoring), imported above and re-exported here. A second
// hand-map in this file silently omitted the P2-P6 lower-better metrics and
// scored them inverted in approval (childPoverty, NHS waits, knife crime,
// debt, housing pressure). Deriving from the definitions makes omission
// impossible. (P6d-pre consolidation.)
export { IS_HIGHER_BETTER };

/**
 * Derived demographic readouts that must NOT contribute a monotonic approval
 * term (design §4.3.1 / §4.7 scoring-channel). They are still surfaced metrics
 * (their UI quality badge in `metricScoring.THRESHOLDS` is unaffected) - only the
 * approval contribution is skipped, because each is an engine-derived stock whose
 * real consequences already reach approval through the economic metrics:
 *   - `sexRatio` - target-band readout; teeth are emergent (socialCohesion).
 *   - `dependencyRatio` - structural readout (aging → fiscal drag via economy).
 *   - `populationGrowth` - pure cohort-flow output; a direct term double-counts
 *     the migration/fertility effect already priced into the economic metrics.
 *   - `medianAge` - pure cohort-flow output; excluding it also NEUTRALIZES the
 *     secular-aging approval drift (every country would otherwise slowly lose
 *     approval purely from the intended aging dynamic). (§4.7 audit-P2.)
 * `migrationRate` is deliberately NOT excluded - it is a policy lever players
 * push (the intended coexistence wedge, like the economic metrics), so it keeps
 * a direct approval term.
 */
export const APPROVAL_EXCLUDED_METRICS = new Set([
  "budgetBalance",
  "debtToGdp",
  "sexRatio",
  "dependencyRatio",
  "populationGrowth",
  "medianAge",
  // Realized-flow diagnostic readout (§8.2) - surfaced for UI comparison against
  // the policy migrationRate input, not an approval term.
  "realizedMigrationRate",
  // 2027 world readouts: housing pressure reaches voters through the cost of
  // living, and the education index through re-employment after automation.
  "housingPressure",
  "tertiaryAttainment",
  // Surfaced supply-side trend (P1c-1) - redundant with the gdpGrowth it drives;
  // `laborForce` is a raw headcount. Neither is an approval term.
  "potentialGrowth",
  "laborForce",
  // The growth reference Okun and migration measure against (outputTrend.ts):
  // a diagnostic of gdpGrowth's own history, not a separate outcome.
  "trendGrowth",
  // Cyclical sector signal (P1c-2) - an intermediate; the integrated gdpGrowth
  // carries the approval term.
  "sectorGrowth",
  // Dynamic fiscal-growth factors - engine intermediates that compound the tax
  // base; gdpGrowth + medianIncome already carry the economic-performance signal
  // into approval, so scoring these too would double-count.
  "wageGrowth",
  "tradeGrowth",
  // Per-state confidence drivers - they feed sector margins (consumer) and HQ
  // corp valuation (investor), not approval; gdpGrowth/unemployment already carry
  // the economic-performance signal into approval, so scoring these double-counts.
  "consumerConfidence",
  "investorConfidence",
  // NOTE: the six P6a axis metrics (civilLiberties, nationalPride,
  // militaryReadiness, stateMediaControl, economicFreedom, regulatoryBurden)
  // were excluded at birth and are now UN-EXCLUDED at the P6d cutover - they
  // score approval as electorate-weighted terms (each carries an axis affinity
  // so it lands on the voters who care). See metricAxisAffinity.ts.
]);

const ERA_ANACHRONISTIC_METRICS_PRE2000 = new Set([
  "broadbandAccess",
  "renewableEnergy",
  "energyTransitionProgress",
  "recyclingRate",
  "carbonEmissions",
]);

const PRE2000_PRESETS = new Set(["1953-default", "1979-default", "1991-default", "1999-default"]);

export function getApprovalExcludedMetrics(preset: string, year?: number | null): Set<string> {
  // Flag ON (year set): the era catalog's existence windows are the SSOT for
  // anachronism - isMetricActive gates each term per country/year - so the
  // preset-keyed exclusion set is superseded. Deliberate flips owned by the
  // dry-run: renewableEnergy/recyclingRate become ACTIVE in 1979/1991 worlds
  // (windows 1974/1972), carbonEmissions in 1991 worlds (window 1990).
  if (year != null && Number.isFinite(year)) return APPROVAL_EXCLUDED_METRICS;
  if (PRE2000_PRESETS.has(preset)) {
    return new Set([...APPROVAL_EXCLUDED_METRICS, ...ERA_ANACHRONISTIC_METRICS_PRE2000]);
  }
  return APPROVAL_EXCLUDED_METRICS;
}

/** Default approval when metrics are missing (used for elections and display). */
export const BASE_APPROVAL = 50;

/**
 * Common below-neutral public-expectations drag at full strength. The snapshot
 * ramps it up over a new head of government's first turns in office
 * ({@link publicExpectationsModifier}); this constant is the full value, used
 * wherever the head's start turn is unknown.
 */
export const PUBLIC_EXPECTATIONS_MODIFIER: ActiveModifier = {
  id: "public_expectations",
  label: "Higher public expectations",
  effect: PUBLIC_EXPECTATIONS_FULL_EFFECT,
  marginEffect: 0,
  source: "metric",
};

/**
 * P6d - strength of electorate ideology weighting. Each demographic group
 * weights a metric by `1 + k·(econLeanNorm·econAff + socialLeanNorm·socialAff)`
 * (leans normalized to [−1,1]). k=0 reproduces the ideology-blind average
 * exactly. At k=1 a maximally-aligned group double-weights a metric (×2) and a
 * maximally-opposed group ignores it (floored at 0) - a strong, interpretable
 * range that, on a polarized state, opens a ~4pt conservative-vs-progressive
 * approval gap while keeping the shift-vs-baseline within the ±5pt live bound
 * (GATE 2). Phase C: bumped from 1.0 → 1.3 to give polarized electorates more
 * signal separation without breaking the live-shift bound.
 */
export const APPROVAL_AXIS_WEIGHT_K = 1.3;

/**
 * Population-weighted mean over demographic groups of each group's affinity
 * weight for one metric. Returns 1 (neutral) when k=0, there are no groups, or
 * total population is zero - so the weighting is an identity in the degenerate
 * cases (the k=0 golden master). Per-group weights are floored at 0 so an
 * extreme group can zero-out a metric it is hostile to but never invert it.
 */
export function effectiveMetricWeight(
  affinity: AxisAffinity,
  groups: StateDemographicGroup[],
  k: number
): number {
  if (k === 0 || groups.length === 0) return 1;
  if (affinity.econ === 0 && affinity.social === 0) return 1; // universal good
  let popSum = 0;
  let weighted = 0;
  for (const g of groups) {
    const pop = g.population ?? 0;
    if (pop <= 0) continue;
    const w = Math.max(
      0,
      1 + k * ((g.economicLean / 5) * affinity.econ + (g.socialLean / 5) * affinity.social)
    );
    weighted += pop * w;
    popSum += pop;
  }
  return popSum > 0 ? weighted / popSum : 1;
}

/** Countries whose regions must have census cells, per loaded electorate map. */
const fullSimCountriesByGroups = new WeakMap<object, ReadonlySet<string>>();

/**
 * P6d - each state's census electorate as voter units for electorate-weighted
 * approval, keyed by `${countryId}:${stateId}` so a cross-country state-ID
 * collision (CN HB / DE HB) never returns the wrong electorate. A background
 * country's state without census cells has no entry and its approval stays
 * unweighted; {@link weightingFor} throws for the same gap in a playable or
 * NPP-run country. Pass a Mongo filter to scope the read (e.g. `{ countryId }`
 * or `{ _id: { $in: stateIds, $nin: [...NATIONAL_SCOPE_IDS] }, countryId }`).
 */
export async function loadElectorateGroups(
  db: Db,
  filter: Record<string, unknown> = {}
): Promise<Map<string, StateDemographicGroup[]>> {
  const projection = {
    _id: 1,
    countryId: 1,
    layer1PositionOverrides: 1,
    layer1TurnoutOverrides: 1,
  };
  const [docs, defaultDocs, gameState, tiers] = await Promise.all([
    stateDemographicsCollection(db).find(filter, { projection }).toArray(),
    demographicDefaultsCollection(db).find(filter, { projection }).toArray(),
    getGameStateCollection(db).then((col) =>
      col.findOne(
        { _id: "current" },
        { projection: { preset: 1, currentYear: 1, startingYear: 1 } }
      )
    ),
    loadCountryTiers(db),
  ]);
  const groups = electorateUnitsByRegion(
    docs,
    new Map(defaultDocs.map((d) => [`${d.countryId}:${d._id}`, d])),
    { preset: gameState?.preset, ...eraYearContextFromGameState(gameState) }
  );
  fullSimCountriesByGroups.set(groups, new Set(tiers.fullSimulationIds));
  return groups;
}

/**
 * Build the optional `weighting` arg for a state from a composite-keyed group map.
 * A region with no census is unweighted only in a background country; in a
 * playable or NPP-run country it is missing data and throws.
 */
export function weightingFor(
  groupsByState: Map<string, StateDemographicGroup[]>,
  countryId: string,
  stateId: string
): { groups: StateDemographicGroup[] } | undefined {
  const groups = groupsByState.get(`${countryId}:${stateId}`);
  if (groups && groups.length > 0) return { groups };
  if (fullSimCountriesByGroups.get(groupsByState)?.has(countryId)) {
    throw new Error(`Approval weighting: no census electorate for ${countryId}:${stateId}`);
  }
  return undefined;
}

/**
 * Compute national averages per category/metric from an array of state metrics.
 * Used by calculateStateApproval and by getStateApprovalForElection.
 */
export function computeNationalAveragesFromMetrics(
  allMetrics: StateMetrics[]
): Record<string, Record<string, number>> {
  const averages: Record<string, Record<string, number>> = {};
  for (const category of CATEGORIES) {
    averages[category] = {};
    if (allMetrics.length === 0) continue;
    const metricKeys = [
      ...new Set(allMetrics.flatMap((metrics) => Object.keys((metrics[category] as object) ?? {}))),
    ];
    for (const key of metricKeys) {
      const values = allMetrics
        .map((m) => (m[category] as Record<string, { value: number }>)?.[key]?.value)
        .filter((v): v is number => v !== undefined && Number.isFinite(v));
      if (values.length > 0) {
        averages[category][key] = values.reduce((a, b) => a + b, 0) / values.length;
      }
    }
  }
  return averages;
}

function getMetricValue(
  metrics: StateMetrics,
  category: MetricCategoryId,
  metricId: string
): number | null {
  const cat = metrics[category] as Record<string, { value: number }> | undefined;
  return cat?.[metricId]?.value ?? null;
}

/** Build a flat category→metric→value map from a StateMetrics document. */
export function buildFlatMetrics(
  stateMetrics: StateMetrics
): Record<string, Record<string, number>> {
  const flat: Record<string, Record<string, number>> = {};
  for (const category of CATEGORIES) {
    const catData = stateMetrics[category] as Record<string, { value: number }> | undefined;
    if (!catData) continue;
    flat[category] = {};
    for (const [k, v] of Object.entries(catData)) {
      if (v && typeof v === "object" && "value" in v)
        flat[category][k] = (v as { value: number }).value;
    }
  }
  return flat;
}

/**
 * Pre-modifier state approval score - pure metric-vs-average comparison (0-100).
 * Use calculateStateApproval for the modifier-adjusted final score.
 */
export function computeStateApprovalBase(
  stateMetrics: StateMetrics,
  nationalAverages: Record<string, Record<string, number>>,
  weighting?: { groups: StateDemographicGroup[] },
  // Calculation util, not a seeder: a wrong preset yields a wrong number, it
  // does not write modern data into a historical world. Preset sits after an
  // optional param, so making it required needs a signature reorder across
  // every caller.
  // eslint-disable-next-line no-restricted-syntax
  preset: string = "2019-default",
  /** Live year (null while the era flag is off) - gates inactive-metric terms. */
  year: number | null = null,
  directions: Readonly<Record<string, boolean>> = IS_HIGHER_BETTER
): number {
  // P6d: when demographic groups are supplied, each metric's contribution is
  // scaled by how much the state's electorate (its ideological mix) cares about
  // it. With no groups (or k=0) every weight is 1 → the ideology-blind average.
  const groups = weighting?.groups;
  const excluded = getApprovalExcludedMetrics(preset, year);
  let weightedSum = 0;
  let weightTotal = 0;
  for (const category of CATEGORIES) {
    const catData = stateMetrics[category] as Record<string, { value: number }> | undefined;
    if (!catData) continue;
    const avgCat = nationalAverages[category];
    if (!avgCat) continue;
    for (const metricId of Object.keys(catData)) {
      if (excluded.has(metricId)) continue;
      if (!isMetricActive(metricId, stateMetrics.countryId, year)) continue;
      const value = getMetricValue(stateMetrics, category, metricId);
      const avg = avgCat[metricId];
      if (value == null || avg == null || !Number.isFinite(value) || !Number.isFinite(avg))
        continue;
      const higherBetter = directions[metricId] ?? true;
      // Normalize by |avg| so the deviation's SIGN tracks (value − avg) even when
      // the national average is negative (e.g. budgetBalance deficits) - a signed
      // denom would invert a worse deficit into a positive approval term.
      const denom = Math.abs(avg) < 1e-6 ? 1 : Math.abs(avg);
      const pctDiff = (value - avg) / denom;
      const signedDiff = higherBetter ? pctDiff : -pctDiff;
      const contribution = metricApprovalContribution(signedDiff);
      const weight = groups
        ? effectiveMetricWeight(axisAffinityFor(metricId), groups, APPROVAL_AXIS_WEIGHT_K)
        : 1;
      weightedSum += contribution * weight;
      weightTotal += weight;
    }
  }
  if (weightTotal === 0) return BASE_APPROVAL;
  const adjustment = (weightedSum / weightTotal) * 2.5;
  return Math.max(0, Math.min(100, Math.round((BASE_APPROVAL + adjustment) * 10) / 10));
}

/**
 * Pre-modifier national approval - pure metric comparison on flat averages maps (0-100).
 */
export function computeApprovalBaseFromAverages(
  values: Record<string, Record<string, number>>,
  referenceAverages: Record<string, Record<string, number>>,
  // Calculation util, not a seeder; see the note on computeStateApprovalBase.
  // Tracked on.
  // eslint-disable-next-line no-restricted-syntax
  preset: string = "2019-default",
  countryId?: string | null,
  /** Live year (null while the era flag is off) - gates inactive-metric terms. */
  year: number | null = null
): number {
  const excluded = getApprovalExcludedMetrics(preset, year);
  let sum = 0;
  let count = 0;
  for (const category of CATEGORIES) {
    const catValues = values[category];
    const catRef = referenceAverages[category];
    if (!catValues || !catRef) continue;
    for (const metricId of Object.keys(catValues)) {
      if (excluded.has(metricId)) continue;
      if (!isMetricActive(metricId, countryId ?? undefined, year)) continue;
      const value = catValues[metricId];
      const avg = catRef[metricId];
      if (!Number.isFinite(value) || !Number.isFinite(avg)) continue;
      const higherBetter = IS_HIGHER_BETTER[metricId] ?? true;
      // Normalize by |avg| so the deviation's SIGN tracks (value − avg) even when
      // the national average is negative (e.g. budgetBalance deficits) - a signed
      // denom would invert a worse deficit into a positive approval term.
      const denom = Math.abs(avg) < 1e-6 ? 1 : Math.abs(avg);
      const pctDiff = (value - avg) / denom;
      const signedDiff = higherBetter ? pctDiff : -pctDiff;
      sum += metricApprovalContribution(signedDiff);
      count++;
    }
  }
  if (count === 0) return BASE_APPROVAL;
  const adjustment = (sum / count) * 2.5;
  return Math.max(0, Math.min(100, Math.round((BASE_APPROVAL + adjustment) * 10) / 10));
}

/**
 * Compute state government approval from metrics vs national averages.
 * Applies named modifiers on top of the base metric score. Returns 0-100.
 *
 * @param extraModifiers Optional caller-supplied modifiers (e.g. governor's
 *   State of the State address approval bump). Callers fetch active sources
 *   asynchronously and pass the resolved modifiers here.
 */
export function calculateStateApproval(
  stateMetrics: StateMetrics,
  nationalAverages: Record<string, Record<string, number>>,
  extraModifiers: ActiveModifier[] = [],
  weighting: { groups: StateDemographicGroup[] } | undefined,
  // `preset` is REQUIRED: it selects the era-appropriate excluded-metric set for
  // the base AND the era-gated named modifiers. Making it optional let callers
  // silently score approval with the 2019 ruleset regardless of the live preset,
  // so the region hero, the per-turn snapshot, and the rankings disagreed under
  // non-2019 presets (fix/region-approval). Pass `null` only to mean "use the
  // 2019 default" explicitly.
  preset: string | null,
  // `year` is REQUIRED for the same reason: when the era-aware approval flag is
  // on, every scoring surface must drift together or the hero, snapshot, and
  // rankings disagree again. Pass the world year (null while
  // the flag is off) - never omit it silently.
  year: number | null,
  // SP4: for LAW_COUNTRY_IDS the metric base comes from the hybrid political
  // approval provider (loadPoliticalApprovalBases) instead of the legacy
  // stateMetrics comparison. Named modifiers still apply on top either way.
  baseOverride?: number,
  metricModifiersOverride?: ActiveModifier[]
): number {
  const base = Number.isFinite(baseOverride)
    ? (baseOverride as number)
    : computeStateApprovalBase(
        stateMetrics,
        nationalAverages,
        weighting,
        preset ?? undefined,
        year
      );
  const metricModifiers =
    metricModifiersOverride ??
    evaluateModifiers(buildFlatMetrics(stateMetrics), {
      preset,
      countryId: stateMetrics.countryId,
      year,
    });
  return applyModifiers(base, [...metricModifiers, ...extraModifiers]);
}

/**
 * Compute national government approval as population-weighted average of state approvals.
 */
export function calculateNationalApproval(
  stateApprovals: { stateId: string; approval: number; population: number }[]
): number {
  const totalPop = stateApprovals.reduce((s, x) => s + x.population, 0);
  if (totalPop === 0) return BASE_APPROVAL;
  const weighted = stateApprovals.reduce((s, x) => s + x.approval * x.population, 0) / totalPop;
  return Math.max(0, Math.min(100, Math.round(weighted * 10) / 10));
}

/**
 * Pull active governor-address approval bumps for every state in a country in
 * one query, grouped by stateId. Used by snapshotApprovalHistory so per-turn
 * snapshots include the State of the State bump without an O(N) round trip.
 */
export async function getActiveAddressModifiersByState(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<Map<string, ActiveModifier[]>> {
  const active = await governorAddressesCollection<Document>(db)
    .find({ countryId, "approvalEffect.expiresAtTurn": { $gt: currentTurn } })
    .toArray();
  const map = new Map<string, ActiveModifier[]>();
  for (const addr of active as Array<{
    _id: import("mongodb").ObjectId;
    stateId: string;
    title?: string;
    deliveredByName: string;
    approvalEffect: { amount: number; expiresAtTurn: number };
  }>) {
    const mod: ActiveModifier = {
      id: `address:${addr._id.toString()}`,
      label: addr.title ? `Address: "${addr.title}"` : `Address by ${addr.deliveredByName}`,
      effect: addr.approvalEffect.amount,
    };
    const list = map.get(addr.stateId) ?? [];
    list.push(mod);
    map.set(addr.stateId, list);
  }
  return map;
}

function activeAddressModifier(address: GovernorAddress): ActiveModifier {
  return {
    id: `address:${address._id?.toString() ?? "unknown"}`,
    label: address.title ? `Address: "${address.title}"` : `Address by ${address.deliveredByName}`,
    effect: address.approvalEffect.amount,
  };
}

function activeAddressModifiersByState(addresses: readonly GovernorAddress[]) {
  const grouped = new Map<string, ActiveModifier[]>();
  for (const address of addresses) {
    const list = grouped.get(address.stateId) ?? [];
    list.push(activeAddressModifier(address));
    grouped.set(address.stateId, list);
  }
  return grouped;
}

/**
 * Maximum points a state's stored approval rating may move per turn.
 *
 * Approval is a pure function of live metrics, so metric shocks would
 * otherwise jump the stored rating (and coattails, charts, the national
 * aggregate) several points in a single turn. Damping the SNAPSHOT keeps the
 * derived target intact while the stored, player-visible, election-consumed
 * rating steps toward it at most this many points per turn.
 */
export const APPROVAL_MAX_STEP_PER_TURN = 2;

/**
 * Step `prev` toward `target` by at most `maxStep` points. Pure; adopts the
 * target directly when there is no previous value (first snapshot).
 */
export function dampApprovalStep(
  prev: number | undefined,
  target: number,
  maxStep: number = APPROVAL_MAX_STEP_PER_TURN
): number {
  if (prev == null || !Number.isFinite(prev)) return target;
  const delta = target - prev;
  if (Math.abs(delta) <= maxStep) return target;
  return prev + Math.sign(delta) * maxStep;
}

interface StateApprovalBulkOp {
  updateOne: {
    filter: { _id: string };
    update: {
      $set: {
        stateId: string;
        countryId: CountryId;
        approvalRating: number;
        approvalRawRating: number;
        disapprovalRating: number;
        netApproval: number;
        updatedAt: Date;
        lastSnapshotTurn: number;
        baseApproval?: number;
        activeModifiers?: ActiveModifier[];
      };
      $push: {
        history: { $each: Array<{ turn: number; approval: number; net: number }>; $slice: number };
      };
    };
    upsert: boolean;
  };
}

/**
 * Build the per-region `stateApprovalHistory` bulk-write operations for a turn.
 * Pure (no DB) so it can be unit-tested; each op upserts the region doc and
 * pushes one history entry capped at the last 20 turns - mirroring the national
 * `governmentApprovals` snapshot at region scope.
 */
export function buildStateApprovalBulkOps(
  stateApprovals: Array<{
    stateId: string;
    approval: number;
    rawApproval?: number;
    baseApproval?: number;
    activeModifiers?: ActiveModifier[];
  }>,
  countryId: CountryId,
  turn: number,
  now: Date
): StateApprovalBulkOp[] {
  return stateApprovals.map(
    ({ stateId, approval, rawApproval, baseApproval, activeModifiers }) => ({
      updateOne: {
        filter: { _id: regionalApprovalId(countryId, stateId) },
        update: {
          $set: {
            stateId,
            countryId,
            approvalRating: approval,
            approvalRawRating: rawApproval ?? approval,
            disapprovalRating: 100 - approval,
            netApproval: 2 * approval - 100,
            updatedAt: now,
            lastSnapshotTurn: turn,
            ...(baseApproval !== undefined ? { baseApproval } : {}),
            ...(activeModifiers ? { activeModifiers } : {}),
          },
          $push: {
            // net = approval − disapproval = approval − (100 − approval)
            history: { $each: [{ turn, approval, net: approval - (100 - approval) }], $slice: -20 },
          },
        },
        upsert: true,
      },
    })
  );
}

/**
 * When the records say the sitting head of government took office: the
 * president's election date for a presidential head, else the government
 * formation turn (parliamentary PM, separate PM, NPP-led government). `null`
 * when neither is recorded.
 */
async function recordedHeadSinceTurn(
  db: Db,
  countryId: CountryId,
  head: LeaderReference,
  turn: number,
  formationsByCountry?: Map<
    string,
    Pick<GovernmentFormation, "formedTurn" | "pmCharacterId" | "pmNppId">
  >,
  presidentElectedAtByKey?: ReadonlyMap<string, Date | undefined>
): Promise<number | null> {
  if (!("kind" in head)) {
    const key = `${countryId}:${head.toString()}`;
    const presidentElectedAt = presidentElectedAtByKey?.has(key)
      ? presidentElectedAtByKey.get(key)
      : (
          await electedOfficialsCollection(db).findOne(
            { countryId, officeType: "president", characterId: head },
            { projection: { electedAt: 1 } }
          )
        )?.electedAt;
    const fromElection = turnForDate(presidentElectedAt, turn, new Date(), MS_PER_TURN);
    if (fromElection !== null) return fromElection;
  }
  const formation = formationsByCountry
    ? formationsByCountry.get(countryId)
    : await getGovernmentFormationsCollection(db).findOne(
        { _id: countryId },
        { projection: { formedTurn: 1 } }
      );
  return typeof formation?.formedTurn === "number" ? formation.formedTurn : null;
}

/**
 * Snapshot the current approval rating to the governmentApprovals collection.
 * Called each turn. History is capped at the last 20 entries.
 *
 * When a long-horizon context is supplied, the same scored values are also
 * appended to the durable `approvalTelemetry` series, which
 * keeps every turn. Without a context the operational write is unchanged.
 */
export async function snapshotApprovalHistory(
  db: Db,
  countryId: CountryId,
  turn: number,
  telemetryCtx?: LongHorizonContext,
  bankFailureMods: ActiveModifier[] = [],
  conflicts?: readonly ConflictDoc[],
  world?: ApprovalSnapshotWorldReads
): Promise<void> {
  const run = (reads?: ApprovalSnapshotWorldReads) =>
    withSessionDb(db, (tx) =>
      snapshotApprovalHistoryInSession(
        tx,
        countryId,
        turn,
        telemetryCtx,
        bankFailureMods,
        conflicts,
        reads
      )
    );
  try {
    await run(world);
  } catch (error) {
    if (
      !world ||
      (!world.approvalsByCountry && !world.regionalHistoryByCountry) ||
      boundSession(db) ||
      (error !== STALE_APPROVAL_READS && !isDuplicateKeyError(error))
    ) {
      throw error;
    }
    await run({ ...world, approvalsByCountry: undefined, regionalHistoryByCountry: undefined });
  }
}

const STALE_APPROVAL_READS = new Error("Approval snapshot inputs changed");

export const APPROVAL_SNAPSHOT_PROJECTION = {
  lastSnapshotTurn: 1,
  warExhaustion: 1,
  warExhaustionConflictId: 1,
  approvalRating: 1,
  stateAverage: 1,
  activeNationalModifiers: 1,
  headOfGovernmentKey: 1,
  headOfGovernmentSinceTurn: 1,
  nationalCrisisApproval: 1,
  approvalAdjustment: 1,
  updatedAt: 1,
} as const;

export interface ApprovalSnapshotWorldReads {
  gameStateDoc: GameState | null;
  statesByCountry: Map<
    string,
    {
      _id: string;
      population?: number;
      cachedEconomicLean?: number;
      cachedSocialLean?: number;
      gdp?: number;
    }[]
  >;
  metricsByCountry: Map<string, StateMetrics[]>;
  groupsByState: Awaited<ReturnType<typeof loadElectorateGroups>>;
  addressesByCountry: Map<string, GovernorAddress[]>;
  formationsByCountry: Map<
    string,
    Pick<GovernmentFormation, "formedTurn" | "pmCharacterId" | "pmNppId">
  >;
  approvalsByCountry?: ReadonlyMap<string, GovernmentApproval>;
  cabinetsByCountry?: ReadonlyMap<string, { acting?: boolean; positionId?: string }[]>;
  unionBudgetsByCountry?: ReadonlyMap<
    string,
    Pick<FederalBudget, "unionsBanned" | "unionEnforcementPosture" | "economicFactors">[]
  >;
  regionalHistoryByCountry?: ReadonlyMap<string, StateApprovalHistory[]>;
  orgStatementModifiersByCountry?: ReadonlyMap<string, ActiveModifier[]>;
  politicalMetricsByCountry?: PoliticalApprovalPreload["politicalMetricsByCountry"];
  fairnessByCountry?: ReadonlyMap<string, FairnessGapPreload>;
  headRefByCountry?: ReadonlyMap<CountryId, LeaderReference | null>;
  presidentElectedAtByKey?: ReadonlyMap<string, Date | undefined>;
  consumerInflationExpectationsEnabled?: boolean;
}

async function snapshotApprovalHistoryInSession(
  db: Db,
  countryId: CountryId,
  turn: number,
  telemetryCtx: LongHorizonContext | undefined,
  bankFailureMods: ActiveModifier[],
  conflicts?: readonly ConflictDoc[],
  world?: ApprovalSnapshotWorldReads
): Promise<void> {
  const preloadedApproval = world?.approvalsByCountry?.get(countryId);
  const approvals = governmentApprovalsCollection(db);
  const approvalDoc =
    preloadedApproval ??
    (await approvals.findOne({ _id: countryId }, { projection: APPROVAL_SNAPSHOT_PROJECTION }));
  if ((approvalDoc?.lastSnapshotTurn ?? -1) >= turn) return;

  // Guard preloaded inputs against concurrent decisions and competing snapshots.
  const approvalFilter = {
    _id: countryId,
    ...(preloadedApproval
      ? {
          lastSnapshotTurn: preloadedApproval.lastSnapshotTurn ?? { $exists: false },
          updatedAt: preloadedApproval.updatedAt ?? { $exists: false },
          approvalAdjustment: preloadedApproval.approvalAdjustment ?? { $exists: false },
          nationalCrisisApproval: preloadedApproval.nationalCrisisApproval ?? { $exists: false },
        }
      : {}),
  };

  const gameStateDoc = world
    ? world.gameStateDoc
    : await gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentYear: 1,
            currentTurn: 1,
            startingYear: 1,
            manuallyEnabledSeats: 1,
            preset: 1,
          },
        }
      );
  const { year } = eraYearContextFromGameState(gameStateDoc);
  const preset = gameStateDoc?.preset ?? null;

  const allStates = world
    ? (world.statesByCountry.get(countryId) ?? [])
    : await statesCollection(db)
        .find({ countryId }, { projection: { _id: 1, population: 1 } })
        .toArray();
  const stateIds = allStates.map((state) => state._id);
  const [metrics, groupsByState] = world
    ? [world.metricsByCountry.get(countryId) ?? [], world.groupsByState]
    : await Promise.all([
        // Scope the metrics fetch to the same country so a cross-country state-ID
        // collision (CN HB / DE HB) can't pull in another country's metrics.
        // SP5: merged two-store view (macro + political halves).
        findMergedRegionMetricsMany(db, {
          _id: { $in: stateIds, $nin: [...NATIONAL_SCOPE_IDS] },
          countryId,
        }),
        // P6d: per-state census electorate drives the electorate-weighted approval.
        // Scoped by countryId like the metrics fetch above so a cross-country
        // state-ID collision (CN HB / DE HB) can't pull the wrong electorate.
        loadElectorateGroups(db, { _id: { $in: stateIds }, countryId }),
      ]);

  const allMetrics = metrics.filter(({ _id }) => !NATIONAL_SCOPE_IDS.has(_id));

  // The war block is computed BEFORE the metrics guard below, and persisted on
  // both sides of it. Exhaustion integrates one point per in-game year in
  // whichever direction the country is currently going, so it only reaches the
  // right value if it is stepped EVERY turn. A country that returned early here
  // would freeze its exhaustion - and, once at peace, never finish healing.
  const war = await computeWarApproval(
    db,
    countryId,
    turn,
    {
      exhaustion: approvalDoc?.warExhaustion,
      conflictId: approvalDoc?.warExhaustionConflictId,
    },
    conflicts
  );

  if (allMetrics.length === 0) {
    // No rating to write, but the block still has to move. Only the war state is
    // written: the address and org providers are not run on this path, so
    // storing a war-only modifier list would drop those chips from beside a
    // rating that still includes them. A stale list matching a stale rating is
    // better than a fresh list that contradicts it.
    //
    // `upsert: false` - a country with neither metrics nor an approval document
    // has no exhaustion to heal, and inventing one here would create a document
    // missing every other required field.
    const write = await approvals.updateOne(approvalFilter, {
      $set: {
        lastSnapshotTurn: turn,
        warApprovalTotal: war.total,
        warExhaustion: war.exhaustion,
        warExhaustionConflictId: war.conflictId,
      },
    });
    if (preloadedApproval && write.matchedCount === 0) throw STALE_APPROVAL_READS;
    return;
  }

  const statePopMap = new Map(allStates.map((s) => [s._id, s.population ?? 0]));
  const nationalAverages = computeNationalAveragesFromMetrics(allMetrics);
  const regionalRows = world?.regionalHistoryByCountry
    ? (world.regionalHistoryByCountry.get(countryId) ?? [])
    : undefined;
  const canonicalRows = regionalRows?.every(
    (row) => row._id === regionalApprovalId(countryId, approvalRegionId(row))
  )
    ? regionalRows
    : undefined;
  const [politicalBases, addressModifiersByState, fairnessModifiersByState, prevByState] =
    await Promise.all([
      isPoliticalApprovalCountry(countryId, true)
        ? loadPoliticalApprovalBases(
            db,
            countryId,
            turn,
            world
              ? {
                  gameState: world.gameStateDoc,
                  statesByCountry: world.statesByCountry,
                  metricsByCountry: world.metricsByCountry,
                  groupsByState: world.groupsByState,
                  politicalMetricsByCountry: world.politicalMetricsByCountry,
                }
              : undefined
          )
        : Promise.resolve(null),
      world
        ? activeAddressModifiersByState(world.addressesByCountry.get(countryId) ?? [])
        : getActiveAddressModifiersByState(db, countryId, turn),
      getActiveFairnessGapModifiers(db, countryId, world?.fairnessByCountry?.get(countryId)),
      canonicalRows
        ? new Map(canonicalRows.map((row) => [approvalRegionId(row), row]))
        : prepareRegionalApprovalHistory(db, countryId),
    ]);
  const stateApprovals = allMetrics.map((metrics) => {
    const stateId = metrics._id;
    const weighting = weightingFor(groupsByState, countryId, String(stateId));
    const base =
      politicalBases?.byRegion.get(stateId) ??
      (isPoliticalApprovalCountry(countryId, true)
        ? BASE_APPROVAL
        : computeStateApprovalBase(
            metrics,
            nationalAverages,
            weighting,
            preset ?? undefined,
            year
          ));
    const modifiers = [
      ...(politicalBases?.modifiersByRegion?.get(stateId) ??
        evaluateModifiers(buildFlatMetrics(metrics), { countryId, preset, year })),
      ...(addressModifiersByState.get(stateId) ?? []),
      ...(fairnessModifiersByState.get(stateId) ?? []),
      ...(politicalBases?.regionalModifiersByRegion?.get(stateId) ?? []),
    ];
    const previous = prevByState.get(stateId);
    return {
      stateId,
      base,
      population: statePopMap.get(stateId) ?? 0,
      ...regionalApprovalSnapshot(
        base,
        modifiers,
        previous?.approvalAdjustment ?? 0,
        previous,
        APPROVAL_MAX_STEP_PER_TURN
      ),
    };
  });
  const dampedStateApprovals = stateApprovals;

  const nationalRegions = allMetrics.map((metrics) => ({
    stateId: metrics._id,
    population: statePopMap.get(metrics._id) ?? 0,
    approval: calculateStateApproval(
      metrics,
      nationalAverages,
      [],
      weightingFor(groupsByState, countryId, String(metrics._id)),
      preset,
      year,
      isPoliticalApprovalCountry(countryId, true)
        ? (politicalBases?.byRegion.get(metrics._id) ?? BASE_APPROVAL)
        : undefined,
      politicalBases?.modifiersByRegion?.get(metrics._id)
    ),
  }));
  const previousStateAverage =
    approvalDoc?.stateAverage ??
    (Number.isFinite(approvalDoc?.approvalRating)
      ? buildApprovalBreakdown(
          approvalDoc!.approvalRating,
          approvalDoc!.activeNationalModifiers ?? []
        ).stateAverage
      : undefined);
  const stateAverage = dampApprovalStep(
    previousStateAverage,
    calculateNationalApproval(nationalRegions)
  );
  let approval = stateAverage;

  // Every national-scope modifier goes through ONE applyModifiers call:
  // head-of-government address bump (country level, not per-state), international
  // joint statements (bounded, time limited), and the war block (one modifier
  // per term). Chaining would round twice and let each source spend its own
  // POSITIVE_MODIFIER_NET_CAP, and the stored modifier list must match exactly
  // what the rating consumed so chips cannot disagree with it.
  const nationalAddressMods = world
    ? (world.addressesByCountry.get(countryId) ?? [])
        .filter((address) => address.stateId === getNationalStateId(countryId))
        .map((address) => ({ ...activeAddressModifier(address), source: "address" as const }))
    : await getActiveNationalAddressModifier(db, countryId, turn);
  const orgStatementMods = world?.orgStatementModifiersByCountry
    ? (world.orgStatementModifiersByCountry.get(countryId) ?? [])
    : await getActiveOrgStatementModifiersByCountry(db, countryId, turn);

  const cabinetMembers = world?.cabinetsByCountry
    ? (world.cabinetsByCountry.get(countryId) ?? [])
    : await cabinetMembersCollection(db)
        .find({ countryId }, { projection: { acting: 1, positionId: 1 } })
        .toArray();
  const rosterSeatIds = resolveCabinetRoster(
    getCabinetPositions(countryId),
    year,
    new Set(gameStateDoc?.manuallyEnabledSeats ?? [])
  )
    .filter((position) => !position.isHeadOfGovernment)
    .map((position) => position.id);
  const cabinetMods = buildCabinetApprovalModifiers(
    cabinetMembers,
    countryId,
    rosterSeatIds.length > 0 ? new Set(rosterSeatIds) : undefined
  );

  // Public expectations ramp up over the sitting head of government's first
  // turns in office. The head is read once per country per turn and the tenure is
  // stored on the approval document written below. A failed lookup carries the
  // stored tenure forward untouched: reading it as a vacancy would restart the
  // honeymoon when the lookup recovered.
  const storedTenure =
    approvalDoc && approvalDoc.headOfGovernmentKey !== undefined
      ? {
          key: approvalDoc.headOfGovernmentKey,
          sinceTurn: approvalDoc.headOfGovernmentSinceTurn ?? null,
        }
      : undefined;
  let tenure = storedTenure ?? { key: null, sinceTurn: null };
  try {
    const head = world?.headRefByCountry?.has(countryId)
      ? (world.headRefByCountry.get(countryId) ?? null)
      : await getHeadOfGovernmentReference(db, countryId);
    const headKey = head ? ("kind" in head ? `npp:${head.id.toString()}` : head.toString()) : null;
    // First observation only (one extra read, once per country, ever): seed the
    // start from the records so a sitting leader keeps the honeymoon they are owed.
    const seed =
      storedTenure === undefined && head
        ? await recordedHeadSinceTurn(
            db,
            countryId,
            head,
            turn,
            world?.formationsByCountry,
            world?.presidentElectedAtByKey
          )
        : null;
    tenure = advanceHeadTenure(storedTenure, headKey, turn, seed);
  } catch {
    // keep the stored tenure
  }
  // The honeymoon lasts the head of government's whole term (owner).
  const countryConfig = getCountryConfig(countryId, gameStateDoc?.preset);
  const headOffice = countryConfig.officeTypes.find(
    (office) => office.key === getHeadOfGovernmentOfficeKey(countryId, gameStateDoc?.preset)
  );
  const expectationsMod = publicExpectationsModifier(
    tenure.sinceTurn,
    turn,
    expectationsRampTurns(headOffice, countryConfig.lowerElectionSystem)
  );
  const unionBudget = world?.unionBudgetsByCountry
    ? world.unionBudgetsByCountry.get(countryId)?.[0]
    : await federalBudgetCollection(db).findOne(
        { countryId },
        { projection: { unionsBanned: 1, unionEnforcementPosture: 1 } }
      );
  const unionEnforcementMod = enforcementApprovalModifier(
    unionBudget?.unionsBanned === true,
    unionBudget?.unionEnforcementPosture
  );
  const priceStabilityMod =
    world?.consumerInflationExpectationsEnabled === true &&
    typeof unionBudget?.economicFactors?.inflationRate === "number"
      ? computePriceStabilityApprovalModifier({
          inflationRate: unionBudget.economicFactors.inflationRate,
          targetInflation: getInflationTarget(countryId, gameStateDoc?.currentYear),
          offTargetInflationStreak: unionBudget.economicFactors.offTargetInflationStreak,
        })
      : null;

  // The war block now contributes one modifier per term rather than one netted
  // total, so its positive terms compete for POSITIVE_MODIFIER_NET_CAP alongside
  // the address bump and any joint statements, where the netted block used to be
  // immune. It only matters when the national positives clear the cap at all -
  // roughly an address plus two endorsements plus a war going well - and then a
  // winning front is capped the same way every other positive is. That is the
  // consistent reading and it is deliberate; raising or exempting the cap is a
  // balance decision, not a side effect of splitting a chip.
  const nationalMods = [
    ...nationalAddressMods,
    ...orgStatementMods,
    ...war.modifiers,
    ...cabinetMods,
    ...bankFailureMods,
    ...(unionEnforcementMod ? [unionEnforcementMod] : []),
    ...(priceStabilityMod ? [priceStabilityMod] : []),
  ];
  const crisisApproval = nationalCrisisApprovalSnapshot(
    approvalDoc?.nationalCrisisApproval,
    turn,
    tenure
  );
  const allNationalMods = [
    expectationsMod,
    ...nationalMods,
    ...(politicalBases?.nationalModifiers ?? []),
    ...adjustmentModifiers(approvalDoc?.approvalAdjustment),
    ...crisisApproval.modifiers,
  ];
  approval = applyModifiers(approval, allNationalMods);

  const nationalSmoothing =
    Math.round((stateAverage - calculateNationalApproval(nationalRegions)) * 10) / 10;
  const nationalWrite = await approvals.updateOne(
    approvalFilter,
    {
      $set: {
        countryId,
        approvalRating: approval,
        approvalRawRating: unclampedApproval(stateAverage, allNationalMods),
        stateAverage,
        lastSnapshotTurn: turn,
        approvalBase: politicalBases?.national ?? BASE_APPROVAL,
        activeRegionalModifiers: politicalBases?.modifiersByRegion
          ? [
              ...regionalModifierBreakdown(
                nationalRegions.map((state) => ({
                  base: politicalBases.byRegion.get(state.stateId) ?? BASE_APPROVAL,
                  approval: state.approval,
                  population: state.population,
                  modifiers: [...(politicalBases.modifiersByRegion?.get(state.stateId) ?? [])],
                }))
              ),
              ...(nationalSmoothing !== 0
                ? [
                    {
                      id: "national_performance_smoothing",
                      label: "Gradual movement toward target",
                      effect: nationalSmoothing,
                      marginEffect: 0,
                      source: "metric" as const,
                    },
                  ]
                : []),
            ]
          : [
              {
                id: "regional_conditions",
                label: "Regional conditions (population weighted)",
                effect:
                  Math.round((stateAverage - (politicalBases?.national ?? BASE_APPROVAL)) * 10) /
                  10,
                source: "metric" as const,
                marginEffect: 0,
              },
            ],
        disapprovalRating: 100 - approval,
        netApproval: approval - (100 - approval),
        source: "aggregate" as const,
        warApprovalTotal: war.total,
        warExhaustion: war.exhaustion,
        warExhaustionConflictId: war.conflictId,
        activeNationalModifiers: allNationalMods,
        headOfGovernmentKey: tenure.key,
        headOfGovernmentSinceTurn: tenure.sinceTurn,
        updatedAt: new Date(),
      },
      ...(Object.keys(crisisApproval.expired).length > 0 ? { $unset: crisisApproval.expired } : {}),
      $push: {
        history: {
          $each: [{ turn, approval, net: approval - (100 - approval), stateAverage }],
          $slice: -20,
        },
      },
    },
    { upsert: !preloadedApproval }
  );
  if (preloadedApproval && nationalWrite.matchedCount === 0) throw STALE_APPROVAL_READS;

  // Per-region approval history (mirrors the national snapshot at region scope)
  // so the regional metrics tab can chart approval over time. Uses the same
  // per-state approvals computed above (incl. governor-address modifiers).
  const stateApprovalOps = buildStateApprovalBulkOps(
    dampedStateApprovals.map((s) => ({
      stateId: s.stateId,
      approval: s.approval,
      rawApproval: s.raw,
      baseApproval: s.base,
      activeModifiers: s.modifiers,
    })),
    countryId,
    turn,
    new Date()
  );
  if (stateApprovalOps.length > 0) {
    const ops = canonicalRows
      ? stateApprovalOps.map(({ updateOne }) => {
          const previous = prevByState.get(updateOne.update.$set.stateId);
          return {
            updateOne: {
              ...updateOne,
              filter: {
                ...updateOne.filter,
                approvalAdjustment: previous?.approvalAdjustment ?? { $exists: false },
              },
              upsert: !previous,
            },
          };
        })
      : stateApprovalOps;
    const regionalWrite = await stateApprovalHistoryCollection(db).bulkWrite(
      ops as AnyBulkWriteOperation<StateApprovalHistory>[]
    );
    if (canonicalRows && regionalWrite.matchedCount + regionalWrite.upsertedCount !== ops.length) {
      throw STALE_APPROVAL_READS;
    }
  }

  // Legacy publication is deferred until the ratings commit.
  if (storedTenure?.key && storedTenure.key !== tenure.key) {
    const departedKey = storedTenure.key;
    try {
      await afterCommit(db, async () => {
        try {
          await recordLeaderDeparture(unboundDb(db), {
            countryId,
            leaderKey: departedKey,
            sinceTurn: storedTenure.sinceTurn,
            nextKey: tenure.key,
            turn,
            exitApproval:
              typeof approvalDoc?.approvalRating === "number" ? approvalDoc.approvalRating : null,
          });
        } catch (err) {
          logger.error("Approval", `Leader legacy failed for ${countryId}`, err);
        }
      });
    } catch (err) {
      logger.error("Approval", `Leader legacy failed for ${countryId}`, err);
    }
  }
  // Telemetry and operational ratings share the same atomic snapshot.
  if (telemetryCtx) {
    const netOf = (value: number): number => value - (100 - value);
    await appendApprovalTelemetry(db, telemetryCtx, countryId, turn, {
      approval,
      net: netOf(approval),
      states: dampedStateApprovals.map((s) => ({
        stateId: s.stateId,
        approval: s.approval,
        net: netOf(s.approval),
      })),
    });
  }
}
