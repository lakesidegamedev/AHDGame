/**
 * Granular-cell electorate substrate for the vote engine
 * The electorate. Not a flag any more — every country has a Layer-1 model.
 *
 * WHAT THIS IS
 * ------------
 * When the flag is ON, per-state vote-share computation runs over granular
 * demographic cells (the cross-product of Layer-1 census dimensions, IPF-raked
 * to state marginals — the same derivation the granular poll uses via
 * `deriveGranularCells[Generic]`). This module builds the SUBSTRATE for the engines:
 * a synthetic `DemographicCategory[]` + `StateDemographics` + `liveTurnouts`
 * whose "groups" are coalesced cells, plus bucket-keyed inputs
 * (`bucketApprovals`, `partyGroupFavorability`) remapped onto those cells.
 *
 * The vote-distribution engines (`voteDistribution.ts`,
 * `voteDistributionSwingFlow.ts`) are NOT modified: they iterate whatever
 * categories/groups they are handed, so feeding them cell-shaped inputs swaps
 * the electorate substrate while preserving the appeal formula's structure and
 * coefficients exactly (policy-distance appeal dominance, favorability
 * weighting, org/reg/support multipliers — all untouched).
 *
 * PERFORMANCE (hot loop is per-state per-turn)
 * --------------------------------------------
 * 1. PRUNE: cells below `ELECTORATE_PRUNE_FLOOR` (0.25% of the electorate) are
 *    dropped, then each present bucket's largest pruned cells are reprieved
 *    until it keeps `ELECTORATE_REPRESENTATION_FRACTION` (half) of its
 *    marginal mass, and the remainder renormalized (inside the cell
 *    derivation).
 * 2. COALESCE: surviving cells are merged into "units" on quantized
 *    (economicLean, socialLean, turnout) — `LEAN_QUANT` / `TURNOUT_QUANT`.
 *    Appeal only depends on a unit's leans, so coalescing IS the
 *    "memoize appeal on quantized leans" mitigation: each distinct quantized
 *    lean pair is evaluated once per candidate instead of once per cell.
 *    Merged units store share-WEIGHTED means (not bin centers) so the
 *    quantization error stays well under the bin width. Approval / favorability
 *    / turnout remaps are linear in bucket membership, so coalescing is exact
 *    for them: each unit carries the share-weighted `bucketWeights` of its
 *    member cells.
 * 3. MEMOIZE: the derived unit list is cached per
 *    (country, state, preset, turnout-modifier signature) — cell derivation
 *    (IPF) does not rerun for every election sharing a state on a turn.
 *
 * TURNOUT COMPOSITION (documented choice)
 * ---------------------------------------
 * Cell base turnout comes from `deriveGranularCellsGeneric`: the GEOMETRIC
 * MEAN of the cell's per-bucket `DEMOGRAPHIC_TURNOUT_RATES`, rescaled so the
 * population-weighted mean matches the marginal-weighted baseline (same
 * composition the granular poll ships with). GOTV/canvassing/suppression
 * modifiers fold in as:
 *  - US dim-keyed modifiers (`modifiers.race.white = -9.6`) — added directly
 *    to the bucket rate before cell derivation (native granularity).
 *  - Non-US worlds — the same dim-keyed modifiers apply to the country's own
 *    bucket rates, so targeting is as granular as the US path.
 *  - `ideology`-dim modifiers have no cell axis (ideology is non-exclusive and
 *    not part of the cross-product) and are dropped on the granular path
 *    (documented limitation).
 *
 * APPROVAL / FAVORABILITY COMPOSITION (documented choice)
 * -------------------------------------------------------
 * unit value = Σ over "dim:key" of bucketWeight × bucketValue, clamped to
 * [-100, 100].
 *
 * LEGISLATION-DRIVEN LEAN DRIFT (documented choice)
 * -------------------------------------------------
 * Cell leans derive from era positions + census. Bucket-targeted legislation
 * drift lives on the live doc's Layer-1 overlay and is folded onto unit leans
 * (clamped to [-5, 5]). Population drift is not folded (cell shares are
 * census-marginal-raked; the channel is capped at ~0.1%/turn — documented
 * limitation).
 *
 * DURABLE BASE-VALUE SHIFTS: ERA CHECKPOINTS (`layer1PositionOverrides`)
 * -----------------------------------------------------------------------
 * The lean-DELTA fold above is deliberately zero-sum-neutral for a shift that
 * moves both `stateDemographics` and `demographicDefaults` together (that's
 * exactly how `src/lib/demographics/eraCheckpoints.ts` avoids fighting the
 * decay-to-baseline channel) — so it is the WRONG channel for a realignment
 * to use, and historically was: it never reached this substrate through that
 * path. Checkpoints instead accumulate a separate, durable
 * `demographicDefaults.layer1PositionOverrides` overlay: a per-(dimension,
 * bucket) delta applied via `applyPositionOverlay` directly to the resolved
 * Layer-1 position table BEFORE `deriveGranularCells[Generic]` runs — i.e. to
 * the actual base value a cell's lean is averaged from, not a post-hoc fold
 * on the derived unit. It is threaded through `deriveGranularElectorateUnits`
 * (part of the unit-cache key, since it changes the derivation) rather than
 * folded post-derivation like the lean-delta channel, and it is never
 * decayed — see the type doc on `Layer1PositionOverlay`
 * (`src/lib/db/types/demographics.ts`).
 *
 * DURABLE BASE-VALUE SHIFTS: TURNOUT (`layer1TurnoutOverrides`)
 * ----------------------------------------------------------------
 * A durable TURNOUT shift (the Voting Rights Act's enfranchisement effect is
 * the worked example — see `src/lib/demographics/eraCheckpoints.ts` /
 * `DemographicEffect.permanent` in `src/lib/db/types/legislation.ts`) cannot
 * reuse the lean-DELTA fold OR `layer1PositionOverrides` for the same reason:
 * it needs its own overlay, `demographicDefaults.layer1TurnoutOverrides`, a
 * per-(dimension, bucket) turnout-RATE delta applied via
 * `applyTurnoutRateOverlay` to the composed bucket-rate table
 * `buildUsTurnoutRates` builds, BEFORE `deriveGranularCells[Generic]` runs —
 * i.e. to the actual bucket rate a cell's turnout is geometric-meaned from,
 * not a post-hoc fold on the derived unit's turnout (the TURNOUT DRIFT this
 * module already documents as "deliberately NOT folded" above is the
 * live-vs-defaults delta on `groups[id].turnout`; this overlay is a distinct,
 * separately-durable substrate, not a relaxation of that documented
 * exclusion). Threaded through `deriveGranularElectorateUnits` (part of the
 * unit-cache key) exactly like the position overlay, and never decayed — see
 * the type doc on `Layer1TurnoutOverlay` (`src/lib/db/types/demographics.ts`).
 */

import type { ElectorateUnit } from "./electorateUnit";
import { isBucketTarget } from "./turnoutTarget";
import { clamp } from "@/lib/numeric/rules";
import {
  AD_TURNOUT_BOOST_CAP,
  targetedAdBonuses,
  targetedAdTurnoutBoosts,
  usesCampaignAds,
  type CampaignCell,
  type Position,
} from "@/lib/campaignTargeting/rules";

import type {
  DemographicCategory,
  Layer1PositionOverlay,
  CensusGroupView,
  Layer1TurnoutOverlay,
  StateDemographics,
} from "@/lib/db/types/demographics";
import type { StateDemographicTurnout } from "@/lib/db/types/stateDemographicTurnout";
import type { EnrichedCandidate } from "@/lib/elections/engine/types";
import type { CountryId } from "@/lib/constants/countries";
import type { EraId } from "@/lib/seeds/presetSelector";
import { eraForPreset } from "@/lib/seeds/presetSelector";
import { DEMOGRAPHIC_TURNOUT_RATES } from "@/lib/seeds/demographicCategories";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import { stateCensusData } from "@/lib/seeds/stateDemographics";
import type { Layer1Config } from "@/lib/seeds/stateDemographicsPure";
import { getCountryLayer1Model, regionalElectoratePositions } from "@/lib/seeds/international";
import { resolveGranularPositions } from "@/lib/actions/granularPollPayload";
import {
  deriveGranularCells,
  deriveGranularCellsGeneric,
  COUNTRY_PRIORS,
  GRANULAR_DIMENSIONS,
  type ConditionedLeanOffset,
  type GenericGranularCell,
  type GenericGranularDimInput,
  type GranularDim,
} from "./granularCells";
import { conditionedOffsetsAtAnchor } from "@/lib/seeds/demographicCategories";
import { getConditionedOffsetsForYear } from "@/lib/seeds/eraPositionsForYear";
import {
  getCountrySubstrateForYear,
  getUsSubstrateForYear,
  type CountryLayer1Substrate,
} from "@/lib/seeds/eraSubstrateForYear";
import { recordEraInterpolationFallback } from "@/lib/seeds/eraInterpolation";
import { getUsTurnoutRatesForYear } from "@/lib/seeds/eraSubstrateForYear";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import {
  liveElectorateAgeMarginals,
  applyRegisteredShareToParticipation,
  resolveCompetitiveness,
  resolveIssueSalience,
  resolveParticipation,
  reweightSharesToMarginal,
  summarizeParticipation,
  type AgeSexVectorInput,
  type ParticipationLedger,
  type ParticipationSummary,
} from "./v2/rules";
import {
  demographicsV2CalibrationForCountry,
  type DemographicsV2Calibration,
} from "./v2/calibration";
import { eligibleRegionalDimensions, retainRegionalRepresentation } from "./rules/regionalCoverage";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { RP_MACRO_REGIONS, isRpRegionId } from "@/lib/world/rp/rpModeManifest";
import { US_STATES } from "@/lib/countries/us/usStateCodes";

/**
 * Live-clock context for Layer-1 derivation. `year` null means "the era system
 * is off for this world" and every path below stays byte-identical to the
 * legacy preset-driven behavior.
 */
export interface EraYearContext {
  year?: number | null;
  startingYear?: number | null;
}

/** Cells below this electorate share are pruned + renormalized (0.25%). */
export const ELECTORATE_PRUNE_FLOOR = 0.0025;
/**
 * Representation guard for pruning: after the floor cut, every bucket with a
 * nonzero census marginal keeps at least this fraction of its marginal mass
 * (largest pruned cells reprieved first). A mass/representation rule, not a
 * per-state exception — see `preserveBucketRepresentation` in
 * `granularCells.ts`. Pure function of the census inputs, so like the floor it
 * needs no unit-cache key entry beyond the inputs already keyed.
 */
export const ELECTORATE_REPRESENTATION_FRACTION = 0.5;
/** Lean quantization step for coalescing cells into units. */
export const LEAN_QUANT = 0.5;
/** Turnout quantization step (percentage points) for coalescing. */
export const TURNOUT_QUANT = 5;
/** Synthetic category id the engines iterate when the flag is on. */
export const GRANULAR_CATEGORY_ID = "granularCells";

/** A coalesced group of granular cells sharing quantized lean/turnout. */
export interface GranularElectorateUnit {
  /** Exact identity intersections retained for nonlinear campaign response. */
  campaignCells?: CampaignCell[];
  id: string;
  /** Electorate share (0..1) of the merged cells. */
  share: number;
  /** Share-weighted mean leans of member cells. */
  economicLean: number;
  socialLean: number;
  /** Share-weighted mean turnout (0..100) of member cells. */
  turnout: number;
  /** Share-weighted bucket membership ("dim:key" → 0..1) of member cells. */
  bucketWeights: Record<string, number>;
}

export interface GranularSubstrateInput {
  /** What-if previews must not evict the turn processor's electorate cache. */
  cache?: "shared" | "bypass";
  campaignRulesVersion?: number;
  currentTurn?: number;
  countryId: CountryId | string;
  stateId: string;
  preset?: string;
  /** GOTV/canvassing/suppression modifiers doc for the state (may be null). */
  turnoutDoc?: StateDemographicTurnout | null;
  statePopulation: number;
  /** Live state doc: carries the Layer-1 overlays folded onto unit leans and turnout. */
  demographics: StateDemographics;
  /** Candidates whose `bucketApprovals` should be remapped onto units. */
  enriched: EnrichedCandidate[];
  /** Address-driven `${partyId}:${dim}:${bucket}` favorability deltas (optional). */
  partyGroupFavorabilityByKey?: Map<string, number>;
  /**
   * Seeded per-state snapshot (`demographicDefaults` collection). When
   * provided, legislation-driven lean drift (live − seeded, per bucket) is
   * folded onto unit leans via the bucket map. Omitted/null = no drift folded.
   */
  demographicDefaults?: StateDemographics | null;
  /**
   * Live in-game year (`gameState.currentYear`). When set, the Layer-1
   * substrate is resolved from the YEAR — census marginals and positions slide
   * between the bracketing era anchors — instead of from the frozen seed
   * `preset`. Null/undefined keeps the preset-driven resolution exactly.
   */
  year?: number | null;
  /**
   * World `gameState.startingYear`. Only used to gate era-checkpoint
   * de-duplication to worlds that run checkpoints; see
   * `checkpointBakedShifts.ts`.
   */
  startingYear?: number | null;
  /** Optional per-bucket turnout point lifts (e.g., union mobilization). */
  extraTurnoutBoostByBucket?: Readonly<Record<string, number>>;
  /** Demographics v2 inputs. Omitted keeps the complete v1 path unchanged. */
  v2?: {
    regionAges: AgeSexVectorInput;
    votingAge?: number;
    /** Share of the eligible electorate legally able to vote, 0..1. */
    registeredShare: number;
    /** Campaign-only turnout change projected into Layer-1 bucket space. */
    contactByBucket?: Readonly<Record<string, number>>;
    calibration?: DemographicsV2Calibration;
  };
}

/** Drop-in replacements for the legacy engine inputs. */
export interface GranularSubstrate {
  campaignCells?: CampaignCell[];
  /** Live units the vote engines iterate. */
  electorate: ElectorateUnit[];
  /**
   * Group-shaped view of the same units, kept only for the lean and weighting
   * helpers that still read stored-group rows.
   */
  demographics: CensusGroupView;
  categories: DemographicCategory[];
  liveTurnouts: Record<string, number>;
  /** Weighted turnout pool over units (replaces `resolveTurnout().totalPool`). */
  totalPool: number;
  enriched: EnrichedCandidate[];
  partyGroupFavorabilityByKey?: Map<string, number>;
  units: GranularElectorateUnit[];
  /** Explainable turnout terms keyed by synthetic electorate unit. */
  participationLedgers?: Record<string, ParticipationLedger>;
  /** Electorate-weighted explanation persisted with the public turn snapshot. */
  participationSummary?: ParticipationSummary;
}

/**
 * Separate modern campaign contact from the ordinary turnout baseline. The
 * contact ledger is written by the canvassing transaction and decays with the
 * modern campaign turnout snapshot.
 */
export function campaignContactByBucket(
  turnoutDoc: StateDemographicTurnout | null | undefined
): Record<string, number> {
  if (!turnoutDoc?.campaignContactModifiers) return {};
  const direct: Record<string, number> = {};
  for (const dimension of Object.keys(turnoutDoc.campaignContactModifiers)) {
    if (dimension === "voterGroups") continue;
    const campaign = turnoutDoc.campaignContactModifiers[dimension] ?? {};
    for (const bucket of Object.keys(campaign)) {
      const delta = campaign[bucket] ?? 0;
      if (!Number.isFinite(delta) || delta === 0) continue;
      direct[`${dimension}:${bucket}`] = delta;
    }
  }
  return direct;
}

// ─── Cell → unit derivation (memoized) ──────────────────────────────────────

const UNIT_CACHE = new Map<string, GranularElectorateUnit[] | null>();
const UNIT_CACHE_MAX = 4000;

/** Test seam: clear the memoized unit cache. */
export function clearGranularElectorateCache(): void {
  UNIT_CACHE.clear();
}

function clampTurnout(v: number): number {
  return Math.max(5, Math.min(95, v));
}

function clampLeanAxis(v: number): number {
  return Math.max(-5, Math.min(5, v));
}

/**
 * Additive overlay of a durable per-(dimension, bucket) position delta
 * (era checkpoints — see the module doc above and `eraCheckpoints.ts`) onto a
 * resolved Layer-1 position table, clamped to the shared −5..+5 lean axis.
 *
 * This modifies the actual BASE VALUE `deriveGranularCellsGeneric` averages a
 * cell's lean from (`dim.positions[bucket]`), not a post-hoc fold on derived
 * units — so a checkpoint's pull lands exactly where "move the electorate's
 * resting point" has to land for this substrate to see it. Pure / side-effect
 * free: returns `base` unchanged (no clone) when there is nothing to apply.
 */
function applyPositionOverlay(
  base: Record<string, Record<string, { economicLean: number; socialLean: number }>>,
  overlay: Layer1PositionOverlay | null | undefined
): Record<string, Record<string, { economicLean: number; socialLean: number }>> {
  if (!overlay) return base;
  let out: Record<string, Record<string, { economicLean: number; socialLean: number }>> | null =
    null;
  for (const [dim, buckets] of Object.entries(overlay)) {
    const baseDim = base[dim];
    if (!baseDim) continue; // dimension not part of this cell model (e.g. non-US) — nothing to shift
    for (const [key, delta] of Object.entries(buckets)) {
      if (!delta) continue;
      const dEcon = delta.economicLean ?? 0;
      const dSoc = delta.socialLean ?? 0;
      if (dEcon === 0 && dSoc === 0) continue;
      if (!out) out = { ...base };
      if (out[dim] === base[dim]) out[dim] = { ...baseDim };
      const cur = out[dim][key] ?? { economicLean: 0, socialLean: 0 };
      out[dim][key] = {
        economicLean: clampLeanAxis(cur.economicLean + dEcon),
        socialLean: clampLeanAxis(cur.socialLean + dSoc),
      };
    }
  }
  return out ?? base;
}

/**
 * Bounds for a composed Layer-1 turnout-RATE bucket value fed into cell
 * derivation. `deriveGranularCells[Generic]`'s geometric mean
 * (`geoMeanTurnout`) is undefined for a zero/negative rate (a fractional
 * power of a negative product is NaN), so a bucket rate must stay strictly
 * positive and comfortably below 100 even under an extreme durable overlay
 * or a stacked suppression modifier — this is a defensive final clamp, not a
 * gameplay-meaningful bound (individual cell/unit turnout is already clamped
 * tighter downstream, [15, 95] / [5, 95]).
 */
const BUCKET_TURNOUT_RATE_MIN = 1;
const BUCKET_TURNOUT_RATE_MAX = 99;

function clampBucketTurnoutRate(v: number): number {
  return Math.max(BUCKET_TURNOUT_RATE_MIN, Math.min(BUCKET_TURNOUT_RATE_MAX, v));
}

/**
 * Additive overlay of a durable per-(dimension, bucket) TURNOUT-RATE delta
 * (era checkpoints / durable "permanent" legislation — see
 * `Layer1TurnoutOverlay`'s doc comment in `src/lib/db/types/demographics.ts`)
 * onto an already-composed bucket-rate table, clamped to stay a valid
 * percentage. The turnout counterpart of `applyPositionOverlay`, but applied
 * as a separate post-composition step (not folded into `buildUsTurnoutRates`'
 * own baseline+modifier sum) so the existing GOTV/canvassing computation
 * above is untouched byte-for-byte when no durable overlay is present. Pure /
 * side-effect free: returns `rates` unchanged (no clone) when there is
 * nothing to apply.
 */
function applyTurnoutRateOverlay(
  rates: Record<string, number>,
  overlayDim: Record<string, number> | undefined
): Record<string, number> {
  if (!overlayDim) return rates;
  let out: Record<string, number> | null = null;
  for (const [key, delta] of Object.entries(overlayDim)) {
    if (!delta) continue;
    const base = rates[key];
    if (base === undefined) continue; // bucket not part of this dim/model — nothing to shift
    if (!out) out = { ...rates };
    out[key] = clampBucketTurnoutRate(base + delta);
  }
  return out ?? rates;
}

/**
 * Bucket-rate table for US cells: era baselines + turnout-doc modifiers +
 * durable overlay.
 *
 * The baselines are year-resolved when the era clock is live — `race.black`
 * participation in 1953 is not 2020's, and modelling it as such gave every
 * historical world a modern electorate. With no year (flag off) this reads the
 * single modern table exactly as before.
 */
function buildUsTurnoutRates(
  stateId: string,
  turnoutDoc: StateDemographicTurnout | null | undefined,
  turnoutOverlay?: Layer1TurnoutOverlay | null,
  yearCtx?: EraYearContext
): Record<GranularDim, Record<string, number>> {
  let eraRates: Record<string, Record<string, number>> | null = null;
  if (yearCtx?.year != null) {
    try {
      eraRates = getUsTurnoutRatesForYear(stateId, yearCtx.year, {
        startingYear: yearCtx.startingYear ?? null,
      }) as unknown as Record<string, Record<string, number>>;
    } catch (err) {
      recordEraInterpolationFallback(
        `turnoutRates:US/${stateId}`,
        `@${yearCtx.year}: ${(err as Error).message}`
      );
    }
  }

  const rates = {} as Record<GranularDim, Record<string, number>>;
  for (const dim of GRANULAR_DIMENSIONS) {
    const baselines = (eraRates?.[dim] ??
      (DEMOGRAPHIC_TURNOUT_RATES[dim] as Record<string, number>)) as Record<string, number>;
    // Legacy dim-keyed modifiers (`modifiers.race.white`) apply natively.
    const dimModifiers = turnoutDoc?.modifiers?.[dim] ?? {};
    const out: Record<string, number> = {};
    for (const [key, baseline] of Object.entries(baselines)) {
      out[key] = baseline + (dimModifiers[key] ?? 0);
    }
    rates[dim] = applyTurnoutRateOverlay(out, turnoutOverlay?.[dim]);
  }
  return rates;
}

/** Aggregate granular electorate cells across an RP macro-region's member states. */
function deriveRpMacroRegionCells(
  countryId: string,
  stateId: string,
  preset: string | undefined,
  turnoutDoc: StateDemographicTurnout | null | undefined,
  positionOverlay?: Layer1PositionOverlay | null,
  turnoutOverlay?: Layer1TurnoutOverlay | null,
  yearCtx?: EraYearContext,
  liveAgeMarginals?: Record<"young" | "mid" | "mature" | "senior", number> | null
): {
  cells: GenericGranularCell[];
  positions: Record<string, Record<string, Position>>;
} | null {
  const def = RP_MACRO_REGIONS[countryId]?.find((region) => region.id === stateId);
  if (!def) return null;
  let rawMemberIds: string[];
  if (def.members !== "*") {
    rawMemberIds = [...def.members];
  } else if (countryHasFeature("usLib", countryId)) {
    rawMemberIds = [...US_STATES];
  } else {
    const era: EraId = eraForPreset(preset ?? DEFAULT_SEED_PRESET);
    const model = getCountryLayer1Model(countryId, era);
    rawMemberIds = model ? Object.keys(model.census) : [];
  }
  const memberIds = rawMemberIds.filter((id) => !isRpRegionId(id));
  const validMembers: Array<{
    memberId: string;
    cells: GenericGranularCell[];
    memberShareSum: number;
    positions: Record<string, Record<string, Position>>;
  }> = [];
  for (const memberId of memberIds) {
    const derived = deriveCellsForState(
      countryId,
      memberId,
      preset,
      turnoutDoc,
      positionOverlay,
      turnoutOverlay,
      yearCtx,
      liveAgeMarginals
    );
    if (!derived || derived.cells.length === 0) continue;
    let memberShareSum = 0;
    for (const cell of derived.cells) {
      if (Number.isFinite(cell.share) && cell.share > 0) memberShareSum += cell.share;
    }
    if (memberShareSum <= 0) continue;
    validMembers.push({
      memberId,
      cells: derived.cells,
      memberShareSum,
      positions: derived.positions,
    });
  }
  if (validMembers.length === 0) return null;

  const memberWeight = 1 / validMembers.length;
  const combinedCells: GenericGranularCell[] = [];
  const positionAcc: Record<
    string,
    Record<string, { econSum: number; socialSum: number; count: number }>
  > = {};

  for (const member of validMembers) {
    const scale = memberWeight / member.memberShareSum;
    for (const cell of member.cells) {
      if (!Number.isFinite(cell.share) || cell.share <= 0) continue;
      combinedCells.push({
        ...cell,
        id: `${member.memberId}:${cell.id}`,
        share: cell.share * scale,
      });
    }
    for (const [dim, byBucket] of Object.entries(member.positions)) {
      const dimAcc = (positionAcc[dim] ??= {});
      for (const [bucket, pos] of Object.entries(byBucket)) {
        if (!Number.isFinite(pos.economicLean) || !Number.isFinite(pos.socialLean)) continue;
        const entry = (dimAcc[bucket] ??= { econSum: 0, socialSum: 0, count: 0 });
        entry.econSum += pos.economicLean;
        entry.socialSum += pos.socialLean;
        entry.count += 1;
      }
    }
  }

  if (combinedCells.length === 0) return null;
  const combinedPositions: Record<string, Record<string, Position>> = {};
  for (const [dim, byBucket] of Object.entries(positionAcc)) {
    const dimOut: Record<string, Position> = {};
    for (const [bucket, entry] of Object.entries(byBucket)) {
      if (entry.count > 0) {
        dimOut[bucket] = {
          economicLean: entry.econSum / entry.count,
          socialLean: entry.socialSum / entry.count,
        };
      }
    }
    combinedPositions[dim] = dimOut;
  }
  return { cells: combinedCells, positions: combinedPositions };
}

/** Derive pruned granular cells for a state, or null when no census exists. */
function deriveCellsForState(
  countryId: string,
  stateId: string,
  preset: string | undefined,
  turnoutDoc: StateDemographicTurnout | null | undefined,
  positionOverlay?: Layer1PositionOverlay | null,
  turnoutOverlay?: Layer1TurnoutOverlay | null,
  yearCtx?: EraYearContext,
  liveAgeMarginals?: Record<"young" | "mid" | "mature" | "senior", number> | null
): {
  cells: GenericGranularCell[];
  positions: Record<string, Record<string, Position>>;
} | null {
  if (isRpRegionId(stateId)) {
    return deriveRpMacroRegionCells(
      countryId,
      stateId,
      preset,
      turnoutDoc,
      positionOverlay,
      turnoutOverlay,
      yearCtx,
      liveAgeMarginals
    );
  }
  const era: EraId = eraForPreset(preset ?? DEFAULT_SEED_PRESET);
  const year = yearCtx?.year ?? null;

  // eslint-disable-next-line local/no-country-literals -- US census path is separate from international models
  if (countryHasFeature("usLib", countryId)) {
    // Year-driven substrate when the era clock is live; otherwise the legacy
    // preset lookup, byte-identical. A structural surprise in the year path
    // must never cost this state its electorate, so it degrades to the legacy
    // path with the fallback recorded (see `eraSubstrateForYear.ts`).
    let config: Layer1Config | null = null;
    let resolvedPositions: ReturnType<typeof resolveGranularPositions> | null = null;
    if (year != null) {
      try {
        const substrate = getUsSubstrateForYear(stateId, year, {
          startingYear: yearCtx?.startingYear ?? null,
        });
        if (substrate) {
          config = substrate.config;
          resolvedPositions = substrate.positions as ReturnType<typeof resolveGranularPositions>;
        }
      } catch (err) {
        recordEraInterpolationFallback(
          `granularElectorate:US/${stateId}`,
          `@${year}: ${(err as Error).message}`
        );
      }
    }
    if (!config) {
      config =
        (getRegionCensusData("US", stateId, preset) as Layer1Config | null) ??
        stateCensusData[stateId] ??
        null;
      if (!config || !("race" in config)) return null;
      resolvedPositions = resolveGranularPositions(config, era, stateId);
    }
    if (!config || !("race" in config) || !resolvedPositions) return null;
    if (liveAgeMarginals) config = { ...config, age: liveAgeMarginals };
    const positions = applyPositionOverlay(
      resolvedPositions,
      positionOverlay
    ) as typeof resolvedPositions;
    // Identity-conditioned corrections (e.g. the 1953 Deep South Black-class
    // correction): a pure function of (state, era/year), so the existing
    // (country, state, preset, year) cache key already disambiguates them —
    // no key change needed, unlike the DB-sourced overlays above.
    const conditionedOffsets: ConditionedLeanOffset[] =
      year != null
        ? getConditionedOffsetsForYear(year, stateId)
        : conditionedOffsetsAtAnchor(era, stateId);
    const usCells = deriveGranularCells(
      config,
      positions,
      buildUsTurnoutRates(stateId, turnoutDoc, turnoutOverlay, yearCtx),
      {
        pruneFloor: ELECTORATE_PRUNE_FLOOR,
        preserveBucketRepresentation: ELECTORATE_REPRESENTATION_FRACTION,
        conditionedOffsets,
      }
    );
    let cells: GenericGranularCell[] = usCells.map((cell) => ({
      id: cell.id,
      buckets: {
        race: cell.race,
        age: cell.age,
        education: cell.education,
        wealth: cell.wealth,
      },
      share: cell.share,
      economicLean: cell.economicLean,
      socialLean: cell.socialLean,
      turnout: cell.turnout,
    }));
    if (liveAgeMarginals) {
      cells = reweightSharesToMarginal(cells, "age", liveAgeMarginals);
    }
    return { cells, positions };
  }

  // Same shape as the US branch: year-driven when the clock is live, legacy
  // era lookup otherwise, and never a throw into the vote path.
  let substrate: CountryLayer1Substrate | null = null;
  if (year != null) {
    try {
      substrate = getCountrySubstrateForYear(countryId, stateId, year);
    } catch (err) {
      recordEraInterpolationFallback(
        `granularElectorate:${countryId}/${stateId}`,
        `@${year}: ${(err as Error).message}`
      );
    }
  }
  if (!substrate) {
    const model = getCountryLayer1Model(countryId, era);
    const regionCensus = model?.census[stateId];
    if (!model || !regionCensus) return null;
    substrate = {
      dims: [...model.dims],
      marginals: regionCensus,
      positions: regionalElectoratePositions(model, stateId),
      turnoutRates: model.turnoutRates,
    };
  }

  const mergedPositions = applyPositionOverlay(substrate.positions, positionOverlay);
  const dims: GenericGranularDimInput[] = substrate.dims.map((name) => ({
    name,
    marginals: name === "age" && liveAgeMarginals ? liveAgeMarginals : substrate.marginals[name],
    positions: mergedPositions[name],
    // Dim-keyed turnout modifiers (`modifiers.race.black`) apply natively here,
    // exactly as they do on the US path — this is where bucket-targeted GOTV
    // and Governor's Addresses land. Keys that are not dimension names never
    // reach a rate table. Applied before the durable overlay so a permanent era shift composes on top of the temporary
    // one, matching the US ordering.
    turnoutRates: applyTurnoutRateOverlay(
      applyTurnoutRateOverlay(substrate.turnoutRates[name], turnoutDoc?.modifiers?.[name]),
      turnoutOverlay?.[name]
    ),
  }));
  const retainRepresentation = retainRegionalRepresentation(countryId, year ?? Number(era));
  let cells = deriveGranularCellsGeneric({
    dims: retainRepresentation
      ? eligibleRegionalDimensions(countryId, dims, substrate.turnoutRates.ethnicity)
      : dims,
    priors: COUNTRY_PRIORS[countryId] ?? {},
    opts: {
      // Keep positive turn-of-century UK/JP cells, excluding zero census cells.
      // At most 720 UK / 1200 JP intersections in the current models;
      // coalescing still bounds the engine units. No database work is added.
      pruneFloor: retainRepresentation ? Number.MIN_VALUE : ELECTORATE_PRUNE_FLOOR,
    },
  });
  if (liveAgeMarginals) {
    cells = reweightSharesToMarginal(cells, "age", liveAgeMarginals);
  }
  if (cells.length === 0) return null;
  return { cells, positions: mergedPositions };
}

/** Coalesce pruned cells into quantized-lean units (see module header). */
function coalesceCells(
  cells: GenericGranularCell[],
  positions?: Record<string, Record<string, Position>>
): GranularElectorateUnit[] {
  interface Acc {
    campaignCells?: CampaignCell[];
    share: number;
    ep: number;
    sp: number;
    turnout: number;
    bucketWeights: Record<string, number>;
  }
  const byKey = new Map<string, Acc>();
  for (const cell of cells) {
    const key = [
      Math.round(cell.economicLean / LEAN_QUANT),
      Math.round(cell.socialLean / LEAN_QUANT),
      Math.round(cell.turnout / TURNOUT_QUANT),
    ].join("|");
    let acc = byKey.get(key);
    if (!acc) {
      acc = { share: 0, ep: 0, sp: 0, turnout: 0, bucketWeights: {} };
      byKey.set(key, acc);
    }
    if (positions) {
      (acc.campaignCells ??= []).push({
        ...cell,
        identities: Object.fromEntries(
          Object.entries(cell.buckets).map(([dim, bucket]) => [
            dim,
            positions[dim]?.[bucket] ?? cell,
          ])
        ),
      });
    }
    acc.share += cell.share;
    acc.ep += cell.share * cell.economicLean;
    acc.sp += cell.share * cell.socialLean;
    acc.turnout += cell.share * cell.turnout;
    for (const [dim, bucket] of Object.entries(cell.buckets)) {
      const k = `${dim}:${bucket}`;
      acc.bucketWeights[k] = (acc.bucketWeights[k] ?? 0) + cell.share;
    }
  }

  const units: GranularElectorateUnit[] = [];
  let i = 0;
  for (const acc of byKey.values()) {
    const bucketWeights: Record<string, number> = {};
    for (const [k, v] of Object.entries(acc.bucketWeights)) {
      bucketWeights[k] = v / acc.share;
    }
    units.push({
      id: `gcell_${i++}`,
      ...(acc.campaignCells ? { campaignCells: acc.campaignCells } : {}),
      share: acc.share,
      economicLean: acc.ep / acc.share,
      socialLean: acc.sp / acc.share,
      turnout: clampTurnout(acc.turnout / acc.share),
      bucketWeights,
    });
  }
  // Stable order (largest first) so unit ids are deterministic per derivation.
  return units.sort((a, b) => b.share - a.share);
}

/**
 * Derive (memoized) the coalesced unit list for a state, or null when the
 * state has no Layer-1 census. GOTV modifiers are already folded into unit
 * turnout.
 */
export function deriveGranularElectorateUnits(
  countryId: string,
  stateId: string,
  preset: string | undefined,
  turnoutDoc: StateDemographicTurnout | null | undefined,
  /**
   * Durable per-(dimension, bucket) position overlay (era checkpoints — see
   * the module doc above). Included in the cache key: unlike the
   * legislation-lean-delta fold (applied post-derivation in
   * `buildGranularElectorateSubstrate`), this overlay changes the derivation
   * itself, so a stale cache entry would silently hide a checkpoint's pull.
   */
  positionOverlay?: Layer1PositionOverlay | null,
  /**
   * Durable per-(dimension, bucket) TURNOUT-RATE overlay (era checkpoints /
   * durable "permanent" legislation — see `Layer1TurnoutOverlay`'s doc
   * comment). Included in the cache key for the SAME reason `positionOverlay`
   * is: it changes the derivation itself (a bucket rate `deriveGranularCells`
   * averages from), so a stale cache entry would silently hide the shift.
   */
  turnoutOverlay?: Layer1TurnoutOverlay | null,
  /**
   * Live-year context. Part of the cache key for the same reason the overlays
   * are: it changes the derivation itself. Without the year here, the first
   * derivation of a state would be reused for every later year and its cells
   * would stay frozen at whatever year happened to be asked for first — the
   * era clock would advance while the electorate silently did not.
   */
  yearCtx?: EraYearContext,
  retainCampaignCells = false,
  cache: "shared" | "bypass" = "shared",
  /** Demographics v2 live electorate age shares. Omitted preserves v1. */
  liveAgeMarginals?: Record<"young" | "mid" | "mature" | "senior", number> | null
): { units: GranularElectorateUnit[] } | null {
  const modifiersSig = turnoutDoc?.modifiers ? JSON.stringify(turnoutDoc.modifiers) : "";
  const overlaySig = positionOverlay ? JSON.stringify(positionOverlay) : "";
  const turnoutOverlaySig = turnoutOverlay ? JSON.stringify(turnoutOverlay) : "";
  const yearSig = yearCtx?.year != null ? `${yearCtx.year}:${yearCtx.startingYear ?? ""}` : "";
  const ageSig = liveAgeMarginals ? JSON.stringify(liveAgeMarginals) : "";
  const cacheKey = `${countryId}|${stateId}|${preset ?? ""}|${modifiersSig}|${overlaySig}|${turnoutOverlaySig}|${yearSig}|${ageSig}|${retainCampaignCells}`;
  if (cache === "shared" && UNIT_CACHE.has(cacheKey)) {
    const cached = UNIT_CACHE.get(cacheKey) ?? null;
    UNIT_CACHE.delete(cacheKey);
    UNIT_CACHE.set(cacheKey, cached);
    if (cached === null) return null;
    return { units: cached };
  }

  let derived: ReturnType<typeof deriveCellsForState> = null;
  try {
    derived = deriveCellsForState(
      countryId,
      stateId,
      preset,
      turnoutDoc,
      positionOverlay,
      turnoutOverlay,
      yearCtx,
      liveAgeMarginals
    );
  } catch {
    derived = null;
  }

  const units = derived
    ? coalesceCells(derived.cells, retainCampaignCells ? derived.positions : undefined)
    : null;
  if (cache === "shared") {
    if (UNIT_CACHE.size >= UNIT_CACHE_MAX) {
      const oldest = UNIT_CACHE.keys().next().value;
      if (oldest !== undefined) UNIT_CACHE.delete(oldest);
    }
    UNIT_CACHE.set(cacheKey, units);
  }
  return derived && units ? { units } : null;
}

// ─── Bucket-keyed → unit-keyed remapping ─────────────────────────────────

/**
 * Remap `dim:bucket`-keyed values (approvals, favorability deltas) onto units.
 * Linear in bucket membership, so it is exact under cell coalescing. Keys that
 * are not buckets and non-finite values are ignored.
 */
export function bucketValuesToUnits(
  bucketValues: Record<string, number>,
  units: GranularElectorateUnit[]
): Record<string, number> {
  const keys = Object.keys(bucketValues).filter(
    (k) => isBucketTarget(k) && Number.isFinite(bucketValues[k]) && bucketValues[k] !== 0
  );
  const out: Record<string, number> = {};
  if (keys.length === 0) return out;
  for (const unit of units) {
    let v = 0;
    for (const k of keys) {
      const w = unit.bucketWeights[k];
      if (w) v += w * bucketValues[k];
    }
    if (v !== 0) out[unit.id] = clamp(v, -100, 100);
  }
  return out;
}

/** Merge a `dim → bucket → axis` overlay into a `"dim:bucket" → value` delta map. */
function addOverlayDeltas(
  deltas: Record<string, number>,
  overlay: Layer1PositionOverlay | undefined,
  axis: "economicLean" | "socialLean"
): void {
  if (!overlay) return;
  for (const [dim, byBucket] of Object.entries(overlay)) {
    for (const [bucket, axes] of Object.entries(byBucket)) {
      const v = axes[axis];
      if (typeof v !== "number" || v === 0) continue;
      const k = `${dim}:${bucket}`;
      deltas[k] = (deltas[k] ?? 0) + v;
    }
  }
}

// ─── Substrate builder ──────────────────────────────────────────────────────

/**
 * Build the granular-cell substrate for one state's vote distribution, or
 * null when the state has no Layer-1 census (callers fall back to the stored
 * group rows — the substrate never hard-fails a turn).
 */
export function buildGranularElectorateSubstrate(
  input: GranularSubstrateInput
): GranularSubstrate | null {
  const liveAgeMarginals = input.v2
    ? liveElectorateAgeMarginals(input.v2.regionAges, input.v2.votingAge)
    : null;
  const derived = deriveGranularElectorateUnits(
    input.countryId,
    input.stateId,
    input.preset,
    input.turnoutDoc,
    // Durable era-checkpoint position overlay — piggybacks on the seeded
    // snapshot doc callers already fetch for the lean-delta fold below (see
    // `Layer1PositionOverlay`'s doc comment for why it lives there).
    input.demographicDefaults?.layer1PositionOverrides,
    // Durable turnout-rate overlay (era checkpoints / durable "permanent"
    // legislation) — same snapshot doc, see `Layer1TurnoutOverlay`'s doc
    // comment for why turnout needs its own overlay rather than reusing the
    // lean-delta fold below (that fold is deliberately zero-sum for a durable
    // shift, and legacy `resolveTurnout` ignores stored turnout drift anyway).
    input.demographicDefaults?.layer1TurnoutOverrides,
    { year: input.year ?? null, startingYear: input.startingYear ?? null },
    usesCampaignAds(input, input.enriched),
    input.cache,
    liveAgeMarginals
  );
  if (!derived || derived.units.length === 0) return null;
  const { units } = derived;

  // Legislation-driven lean drift (see module header), folded into unit leans below.
  const econBucketDeltas: Record<string, number> = {};
  const socBucketDeltas: Record<string, number> = {};
  // Bucket-targeted legislation stores its deviation on the live doc's Layer-1
  // overlay (see `addBucketDriftUpdates` in `demographicEffects.ts`). The DEFAULTS doc's
  // overlay is the durable channel and is already applied inside the
  // derivation above, so folding it again here would double-count it.
  addOverlayDeltas(econBucketDeltas, input.demographics.layer1PositionOverrides, "economicLean");
  addOverlayDeltas(socBucketDeltas, input.demographics.layer1PositionOverrides, "socialLean");
  const econDeltaKeys = Object.keys(econBucketDeltas);
  const socDeltaKeys = Object.keys(socBucketDeltas);
  const foldLean = (
    base: number,
    unit: GranularElectorateUnit,
    keys: string[],
    deltas: Record<string, number>
  ) => {
    if (keys.length === 0) return base;
    let v = base;
    for (const k of keys) {
      const w = unit.bucketWeights[k];
      if (w) v += w * deltas[k];
    }
    return clamp(v, -5, 5);
  };

  // Bucket-targeted legislation's TEMPORARY turnout drift, same live-doc
  // overlay as the lean drift above (the defaults doc's overlay is the durable
  // channel and is already inside the derivation).
  const turnoutDrift: Record<string, number> = {};
  for (const [dim, byBucket] of Object.entries(input.demographics.layer1TurnoutOverrides ?? {})) {
    for (const [bucket, v] of Object.entries(byBucket)) {
      if (typeof v === "number" && v !== 0) turnoutDrift[`${dim}:${bucket}`] = v;
    }
  }
  const turnoutDriftKeys = Object.keys(turnoutDrift);

  const calibration = input.v2
    ? (input.v2.calibration ?? demographicsV2CalibrationForCountry(input.countryId))
    : null;
  const salience = input.v2
    ? resolveIssueSalience(
        input.enriched.map((candidate) => ({
          economic: candidate.charEP,
          social: candidate.charSP,
        })),
        calibration ?? undefined
      )
    : null;
  const competitiveness = input.v2
    ? resolveCompetitiveness(
        input.enriched.map((candidate) => candidate.favorability),
        calibration ?? undefined
      )
    : 0;
  // Vote choice uses squared distance. Scaling both endpoints by sqrt(weight)
  // makes the resulting distance contribution equal the intended axis weight.
  const economicSalienceScale = Math.sqrt(salience?.economic ?? 1);
  const socialSalienceScale = Math.sqrt(salience?.social ?? 1);

  const liveTurnouts: Record<string, number> = {};
  const participationLedgers: Record<string, ParticipationLedger> = {};
  const electorate: ElectorateUnit[] = [];
  const groups: CensusGroupView["groups"] = {};
  const categoryGroups: DemographicCategory["groups"] = [];
  let pool = 0;
  for (const unit of units) {
    let turnout = unit.turnout;
    if (turnoutDriftKeys.length > 0) {
      let drift = 0;
      for (const k of turnoutDriftKeys) {
        const w = unit.bucketWeights[k];
        if (w) drift += w * turnoutDrift[k];
      }
      if (drift !== 0) turnout = clampTurnout(turnout + drift);
    }
    if (input.extraTurnoutBoostByBucket) {
      let extraBoost = 0;
      for (const [k, v] of Object.entries(input.extraTurnoutBoostByBucket)) {
        const w = unit.bucketWeights[k];
        if (w && typeof v === "number" && Number.isFinite(v)) extraBoost += w * v;
      }
      if (extraBoost !== 0) turnout = clampTurnout(turnout + extraBoost);
    }
    if (input.v2 && salience) {
      const contact = Object.entries(input.v2.contactByBucket ?? {}).reduce(
        (sum, [bucket, delta]) => sum + (unit.bucketWeights[bucket] ?? 0) * delta,
        0
      );
      const ledger = applyRegisteredShareToParticipation(
        resolveParticipation(
          {
            baselineTurnout: turnout - contact,
            salience: salience.overall,
            competitiveness,
            accessFriction: 0,
            contactLift: contact,
            saturation: Math.abs(contact) / 20,
          },
          calibration ?? undefined
        ),
        input.v2.registeredShare
      );
      participationLedgers[unit.id] = ledger;
      turnout = ledger.resolvedTurnout;
    }
    const economicLean = clamp(
      foldLean(unit.economicLean, unit, econDeltaKeys, econBucketDeltas) * economicSalienceScale,
      -5,
      5
    );
    const socialLean = clamp(
      foldLean(unit.socialLean, unit, socDeltaKeys, socBucketDeltas) * socialSalienceScale,
      -5,
      5
    );
    const populationPct = unit.share * 100;
    liveTurnouts[unit.id] = turnout;
    electorate.push({ id: unit.id, populationPct, economicLean, socialLean, turnout });
    groups[unit.id] = {
      population: populationPct,
      economicLean,
      socialLean,
      turnout,
    };
    categoryGroups.push({
      id: unit.id,
      name: unit.id,
      defaultEconomicLean: economicLean,
      defaultSocialLean: socialLean,
      defaultTurnout: turnout,
    });
    pool += input.statePopulation * (populationPct / 100) * (turnout / 100);
  }

  const categories: DemographicCategory[] = [
    {
      _id: GRANULAR_CATEGORY_ID,
      name: "Granular Electorate",
      defaultWeight: 100,
      groups: categoryGroups,
    },
  ];
  const demographics: CensusGroupView = {
    ...input.demographics,
    categoryWeights: { [GRANULAR_CATEGORY_ID]: 100 },
    groups,
  };

  // A cell sits in exactly one bucket per dimension, so it carries a delta key
  // when its own bucket for that dimension matches. Same key order as foldLean.
  const splitDeltaKeys = (keys: string[]) =>
    keys.map((key) => {
      const at = key.indexOf(":");
      return [key.slice(0, at), key.slice(at + 1), key] as const;
    });
  const econDeltaParts = splitDeltaKeys(econDeltaKeys);
  const socDeltaParts = splitDeltaKeys(socDeltaKeys);
  const foldCellLean = (
    base: number,
    buckets: Record<string, string>,
    parts: ReturnType<typeof splitDeltaKeys>,
    deltas: Record<string, number>
  ) => {
    if (parts.length === 0) return base;
    let v = base;
    for (const [dim, bucket, key] of parts) {
      if (buckets[dim] === bucket) v += deltas[key];
    }
    return clamp(v, -5, 5);
  };

  // Preserve identities until after the nonlinear response, then average within
  // the same units the election already uses. Buying an ad cannot regroup voters.
  // Built on first read: vote distribution never reads cells, and building
  // them for every state and party dominated projection time.
  const buildCampaignCells = (): CampaignCell[] =>
    units.flatMap((unit) =>
      (unit.campaignCells ?? []).map((cell) => ({
        ...cell,
        // Match the counted unit's live turnout, including temporary turnout drift, while preserving its internal turnout mix.
        turnout:
          unit.turnout > 0
            ? (cell.turnout * liveTurnouts[unit.id]) / unit.turnout
            : liveTurnouts[unit.id],
        economicLean: foldCellLean(
          cell.economicLean,
          cell.buckets,
          econDeltaParts,
          econBucketDeltas
        ),
        socialLean: foldCellLean(cell.socialLean, cell.buckets, socDeltaParts, socBucketDeltas),
        identities: Object.fromEntries(
          Object.entries(cell.identities).map(([dim, position]) => {
            const key = `${dim}:${cell.buckets[dim]}`;
            return [
              dim,
              {
                economicLean: clamp(position.economicLean + (econBucketDeltas[key] ?? 0), -5, 5),
                socialLean: clamp(position.socialLean + (socBucketDeltas[key] ?? 0), -5, 5),
              },
            ];
          })
        ),
      }))
    );
  let campaignCellsMemo: CampaignCell[] | undefined;
  const campaignCellsOf = (): CampaignCell[] => (campaignCellsMemo ??= buildCampaignCells());

  if (
    usesCampaignAds(input, input.enriched) &&
    input.currentTurn != null &&
    input.enriched.some((ec) => Boolean(ec.targetedAds?.length))
  ) {
    const preAdCells = buildCampaignCells();
    const turnoutRemainingByCellId = new Map<string, number>();
    for (const cell of preAdCells) turnoutRemainingByCellId.set(cell.id, 1);
    for (const ec of input.enriched) {
      if (!ec.targetedAds?.length) continue;
      const cellLifts = targetedAdTurnoutBoosts(
        preAdCells,
        { economicLean: ec.charEP, socialLean: ec.charSP },
        ec.targetedAds,
        input.stateId,
        input.currentTurn
      );
      for (const [cellId, lift] of Object.entries(cellLifts)) {
        if (!(lift > 0)) continue;
        const cur = turnoutRemainingByCellId.get(cellId) ?? 1;
        const step = Math.max(0, 1 - lift / AD_TURNOUT_BOOST_CAP);
        turnoutRemainingByCellId.set(cellId, cur * step);
      }
    }
    pool = 0;
    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      const members = unit.campaignCells ?? [];
      if (members.length > 0) {
        const shareSum = members.reduce((sum, cell) => sum + cell.share, 0);
        const lift =
          shareSum > 0
            ? members.reduce((sum, cell) => {
                const remaining = turnoutRemainingByCellId.get(cell.id) ?? 1;
                return sum + cell.share * AD_TURNOUT_BOOST_CAP * (1 - remaining);
              }, 0) / shareSum
            : 0;
        if (lift > 0) {
          const updated = clampTurnout(liveTurnouts[unit.id] + lift);
          liveTurnouts[unit.id] = updated;
          electorate[i].turnout = updated;
          groups[unit.id].turnout = updated;
          categoryGroups[i].defaultTurnout = updated;
        }
      }
      pool += input.statePopulation * (unit.share * (liveTurnouts[unit.id] / 100));
    }
    campaignCellsMemo = undefined;
  }

  const applySalience = (candidate: EnrichedCandidate): EnrichedCandidate =>
    salience
      ? {
          ...candidate,
          charEP: clamp(candidate.charEP * economicSalienceScale, -5, 5),
          charSP: clamp(candidate.charSP * socialSalienceScale, -5, 5),
          ...(candidate.partyEcon == null
            ? {}
            : { partyEcon: clamp(candidate.partyEcon * economicSalienceScale, -5, 5) }),
          ...(candidate.partySocial == null
            ? {}
            : { partySocial: clamp(candidate.partySocial * socialSalienceScale, -5, 5) }),
        }
      : candidate;
  const enriched = input.enriched.map((ec) => {
    const approvals =
      ec.bucketApprovals && Object.keys(ec.bucketApprovals).length > 0
        ? bucketValuesToUnits(ec.bucketApprovals, units)
        : ec.bucketApprovals;
    if (
      !usesCampaignAds(input, input.enriched) ||
      input.currentTurn == null ||
      !ec.targetedAds?.length
    ) {
      return applySalience(
        approvals === ec.bucketApprovals ? ec : { ...ec, bucketApprovals: approvals }
      );
    }
    const bonuses = targetedAdBonuses(
      campaignCellsOf(),
      { economicLean: ec.charEP, socialLean: ec.charSP },
      ec.targetedAds,
      input.stateId,
      input.currentTurn
    );
    const byUnit = Object.fromEntries(
      units.map((unit) => {
        const members = unit.campaignCells ?? [];
        const weight = members.reduce((sum, cell) => sum + cell.share * cell.turnout, 0);
        const bonus = members.reduce(
          (sum, cell) => sum + cell.share * cell.turnout * (bonuses[cell.id] ?? 0),
          0
        );
        return [unit.id, weight > 0 ? bonus / weight : 0];
      })
    );
    return applySalience({ ...ec, bucketApprovals: approvals, targetedAdBonuses: byUnit });
  });

  // Address-driven `${party}:${dim}:${bucket}` favorability deltas → `${party}:${unit}`.
  let partyGroupFavorabilityByKey = input.partyGroupFavorabilityByKey;
  if (partyGroupFavorabilityByKey && partyGroupFavorabilityByKey.size > 0) {
    const byParty = new Map<string, Record<string, number>>();
    for (const [key, delta] of partyGroupFavorabilityByKey) {
      const sep = key.indexOf(":");
      if (sep <= 0) continue;
      const party = key.slice(0, sep);
      const bucketKey = key.slice(sep + 1);
      const rec = byParty.get(party) ?? {};
      rec[bucketKey] = (rec[bucketKey] ?? 0) + delta;
      byParty.set(party, rec);
    }
    const remapped = new Map<string, number>();
    for (const [party, valuesByBucket] of byParty) {
      const unitValues = bucketValuesToUnits(valuesByBucket, units);
      for (const [unitId, v] of Object.entries(unitValues)) {
        remapped.set(`${party}:${unitId}`, v);
      }
    }
    partyGroupFavorabilityByKey = remapped;
  }

  const participationSummary =
    input.v2 && salience && calibration
      ? summarizeParticipation({
          calibration,
          competitiveness,
          issueSalience: salience,
          rows: units.map((unit) => ({
            share: unit.share,
            ledger: participationLedgers[unit.id],
          })),
        })
      : null;

  const substrate: GranularSubstrate = {
    electorate,
    demographics,
    categories,
    liveTurnouts,
    totalPool: Math.round(pool),
    enriched,
    partyGroupFavorabilityByKey,
    units,
    ...(input.v2 ? { participationLedgers } : {}),
    ...(participationSummary ? { participationSummary } : {}),
  };
  if (usesCampaignAds(input, input.enriched)) {
    Object.defineProperty(substrate, "campaignCells", {
      enumerable: true,
      configurable: true,
      get: campaignCellsOf,
      set: (cells: CampaignCell[]) => {
        campaignCellsMemo = cells;
      },
    });
  }
  return substrate;
}
