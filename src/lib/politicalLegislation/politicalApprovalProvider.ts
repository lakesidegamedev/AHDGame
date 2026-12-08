import { loadNationalFiscalApprovalModifiers } from "@/lib/approval/nationalFiscal";
import { loadRegionalDebtApprovalModifiers } from "@/lib/budget/regionalDebtApproval";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
/**
 * Government approval bases and named conditions share one version-aware loader.
 * Metrics v2 compares owner outcomes with frozen opening references;
 * v1 retains its hybrid political board. Surfaces apply conditions and damping
 * through the shared scorer after loading these inputs once per country.
 */

import { isResetV2Country } from "@/lib/resetVersions/rules";
import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { loadResetApprovalModifiers } from "@/lib/resetMetrics/loadApprovalModifiers";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { resolveGameYear } from "@/lib/era/era";
import {
  BASE_APPROVAL,
  computeStateApprovalBase,
  computeNationalAveragesFromMetrics,
  loadElectorateGroups,
  weightingFor,
} from "@/lib/utils/governmentApproval";
import { POLITICAL_METRIC_COUNTRY_IDS } from "@/lib/politicalMetrics/types";
import { NON_PLAYABLE_BOARD_COUNTRY_IDS } from "@/lib/politicalMetrics/seeds/nonPlayableBoardsSchema";
import { approvalComponent, approvalNeutralFor, electorateLean } from "./politicalApproval";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";

/**
 * Every country whose political metrics come from the board: the four
 * anchor-seeded playables plus the 23 derived non-playables.
 *
 * Taken from the board schema, which the seed contract holds the board file to
 * exactly, so this predicate never loads the board table itself.
 */
const BOARD_COUNTRIES = new Set<string>([
  ...POLITICAL_METRIC_COUNTRY_IDS,
  ...NON_PLAYABLE_BOARD_COUNTRY_IDS,
]);

/**
 * True when the country's political consumers read the new-generation pipeline.
 * Approval consumers opt in to v2 successors; legacy political writes do not.
 *
 * Narrows to `CountryId`, not `PoliticalMetricsCountryId`: every member of the
 * set is a real country, but the narrow union means "has authored baseline
 * anchors" and is still just the four playables. Asserting it here would let
 * anchor-only lookups compile against countries that have none.
 */
export function isPoliticalApprovalCountry(
  countryId: string | null | undefined,
  includeMetricsV2Successors = false
): countryId is CountryId {
  return (
    countryId != null &&
    (BOARD_COUNTRIES.has(countryId) || (includeMetricsV2Successors && isResetV2Country(countryId)))
  );
}

export interface PoliticalApprovalBases {
  /** stateId → base approval (BASE_APPROVAL + component, clamped 0–100, rounded 0.1). */
  byRegion: Map<string, number>;
  /** Owner-derived named conditions when Metrics v2 is active. */
  modifiersByRegion?: Map<string, ActiveModifier[]>;
  regionalModifiersByRegion?: Map<string, ActiveModifier[]>;
  /**
   * National treasury fiscal conditions (deficit, debt) under Metrics v2. They
   * judge national approval only; governors answer for their own budgets.
   */
  nationalModifiers?: ActiveModifier[];
  /** Population-weighted national base (same rounding). */
  national: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const clamp100 = (v: number) => Math.max(0, Math.min(100, v));

export interface PoliticalApprovalPreload {
  gameState?:
    | (Parameters<typeof resolveGameYear>[0] & {
        preset?: string | null;
        currentTurn?: number;
        currentYear?: number;
        startingYear?: number;
        resetWorldId?: string | null;
        resetVersionSeeds?: Record<string, unknown>;
        metricsSystemVersion?: number;
        cabinetSystemVersion?: number;
        isProcessing?: boolean;
        processingKind?: string;
        processingTargetTurn?: number;
      })
    | null;
  statesByCountry?: ReadonlyMap<
    string,
    Array<{
      _id: string;
      population?: number;
      cachedEconomicLean?: number;
      cachedSocialLean?: number;
      gdp?: number;
    }>
  >;
  metricsByCountry?: ReadonlyMap<string, Parameters<typeof computeNationalAveragesFromMetrics>[0]>;
  groupsByState?: Awaited<ReturnType<typeof loadElectorateGroups>>;
  politicalMetricsByCountry?: ReadonlyMap<
    string,
    Array<{ _id: string; countryId?: string; values: Record<string, number> }>
  >;
}

/**
 * Load every region's hybrid approval base for one playable country.
 * Returns null when the country has no politicalMetrics docs (pre-seed or
 * non-1953 world) — callers then use BASE_APPROVAL, never the legacy scorer.
 */
export async function loadPoliticalApprovalBases(
  db: Db,
  countryId: CountryId,
  turn?: number,
  preloaded?: PoliticalApprovalPreload
): Promise<PoliticalApprovalBases | null> {
  // The world's preset picks which era's intercept to score against — a
  // non-playable's board sits at a different level per era, so the wrong
  // intercept would lurch its approval.
  const preloadedStates = preloaded?.statesByCountry?.get(countryId);
  const [gameState, states] = await Promise.all([
    preloaded && "gameState" in preloaded
      ? Promise.resolve(preloaded.gameState ?? null)
      : gameStateCollection(db).findOne(
          { _id: "current" },
          {
            projection: {
              preset: 1,
              currentTurn: 1,
              currentYear: 1,
              startingYear: 1,
              resetWorldId: 1,
              resetVersionSeeds: 1,
              metricsSystemVersion: 1,
              cabinetSystemVersion: 1,
              isProcessing: 1,
              processingKind: 1,
              processingTargetTurn: 1,
            },
          }
        ),
    preloadedStates
      ? Promise.resolve(preloadedStates)
      : statesCollection(db)
          .find(
            { countryId },
            {
              projection: {
                _id: 1,
                population: 1,
                cachedEconomicLean: 1,
                cachedSocialLean: 1,
                gdp: 1,
              },
            }
          )
          .toArray(),
  ]);
  const [debtModifiers, resetInputs] = await Promise.all([
    loadRegionalDebtApprovalModifiers(db, countryId, states),
    loadResetApprovalModifiers(
      db,
      countryId,
      states.map((state) => String(state._id)),
      gameState,
      turn
    ),
  ]);
  let legacyNationalModifiers: ActiveModifier[] = [];
  const withDebt = (result: PoliticalApprovalBases): PoliticalApprovalBases => ({
    ...result,
    regionalModifiersByRegion: debtModifiers,
    nationalModifiers: result.nationalModifiers ?? legacyNationalModifiers,
  });
  if (resetInputs) {
    const byRegion = resetInputs.basesByRegion;
    const totalPop = states.reduce((sum, state) => sum + Math.max(0, state.population ?? 0), 0);
    const national =
      totalPop > 0
        ? round1(
            states.reduce(
              (sum, state) =>
                sum +
                (byRegion.get(String(state._id)) ?? BASE_APPROVAL) *
                  Math.max(0, state.population ?? 0),
              0
            ) / totalPop
          )
        : BASE_APPROVAL;
    return withDebt({
      byRegion,
      national,
      modifiersByRegion: resetInputs.modifiersByRegion,
      nationalModifiers: resetInputs.nationalModifiers,
    });
  }
  legacyNationalModifiers = await loadNationalFiscalApprovalModifiers(db, countryId);
  // Successors in a v1 world still use the original relative metric scorer.
  // Opting approval into successor routing must not replace that base with 50.
  if (isResetV2Country(countryId) && !isPoliticalApprovalCountry(countryId)) {
    const preloadedMetrics = preloaded?.metricsByCountry?.get(countryId);
    const [metrics, groups] = await Promise.all([
      preloadedMetrics
        ? Promise.resolve(preloadedMetrics)
        : findMergedRegionMetricsMany(db, {
            countryId,
            _id: { $in: states.map((state) => state._id) },
          }),
      preloaded?.groupsByState
        ? Promise.resolve(preloaded.groupsByState)
        : loadElectorateGroups(db, { countryId }),
    ]);
    const averages = computeNationalAveragesFromMetrics(metrics);
    const year = gameState ? resolveGameYear(gameState) : null;
    const byRegion = new Map(
      metrics.map((metric) => [
        String(metric._id),
        computeStateApprovalBase(
          metric,
          averages,
          weightingFor(groups, countryId, String(metric._id)),
          gameState?.preset,
          year
        ),
      ])
    );
    const totalPop = states.reduce((sum, state) => sum + Math.max(0, state.population ?? 0), 0);
    const national =
      totalPop > 0
        ? round1(
            states.reduce(
              (sum, state) =>
                sum +
                (byRegion.get(String(state._id)) ?? BASE_APPROVAL) *
                  Math.max(0, state.population ?? 0),
              0
            ) / totalPop
          )
        : BASE_APPROVAL;
    return withDebt({ byRegion, national });
  }
  const docs = preloaded?.politicalMetricsByCountry
    ? (preloaded.politicalMetricsByCountry.get(countryId) ?? [])
    : await politicalMetricsCollection(db).find({ countryId }).toArray();
  if (docs.length === 0) return null;

  const stateById = new Map(states.map((s) => [s._id, s]));
  const byRegion = new Map<string, number>();
  let weighted = 0;
  let totalPop = 0;
  for (const doc of docs) {
    const state = stateById.get(doc._id);
    if (!state) continue;
    const lean = state ? electorateLean(state) : 0;
    const base = round1(
      clamp100(
        BASE_APPROVAL +
          approvalComponent(
            { ...doc.values, "economy.fiscal": approvalNeutralFor(countryId, gameState?.preset) },
            lean,
            countryId,
            gameState?.preset
          )
      )
    );
    byRegion.set(doc._id, base);
    const pop = state?.population ?? 0;
    if (pop > 0) {
      weighted += base * pop;
      totalPop += pop;
    }
  }
  const national = totalPop > 0 ? round1(clamp100(weighted / totalPop)) : BASE_APPROVAL;
  return withDebt({ byRegion, national });
}
