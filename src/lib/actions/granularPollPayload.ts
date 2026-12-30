import type { CampaignPollProjection } from "@/lib/campaignTargeting/poll";
import type { DemographicPosition } from "@/lib/seeds/demographicCategories";
import { DEMOGRAPHIC_TURNOUT_RATES, getEraPositions } from "@/lib/seeds/demographicCategories";
import type { Layer1Config } from "@/lib/seeds/stateDemographics";
import type { EraId } from "@/lib/seeds/presetSelector";
import { eraForPreset } from "@/lib/seeds/presetSelector";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import { getCountryLayer1Model, regionalElectoratePositions } from "@/lib/seeds/international";
import {
  getCountrySubstrateForYear,
  getUsSubstrateForYear,
  getUsTurnoutRatesForYear,
} from "@/lib/seeds/eraSubstrateForYear";
import { eraIdForYear } from "@/lib/seeds/eraInterpolation";
import { calcAppeal } from "@/lib/utils/demographicAppeal";
import { NPP_GENERAL_WEIGHT_MULTIPLIER } from "@/lib/elections/engine/constants";
import {
  personalStatTenureRetentionForCandidate,
  type PersonalStatTenureContext,
} from "@/lib/elections/rules/tenureRetention";
import { applyCandidatePersonalVoteWeight } from "./granularPollPayload/rules";
import {
  deriveGranularCells,
  deriveGranularCellsGeneric,
  GRANULAR_DIMENSIONS,
  COUNTRY_PRIORS,
  type GenericGranularCell,
  type GenericGranularDimInput,
  type GranularDim,
} from "@/lib/demographics/granularCells";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { isRpRegionId } from "@/lib/world/rp/rpModeManifest";
import { rpRegionMemberIds } from "@/lib/world/rp/rpRegionMembers";

/** Per-cell candidate vote shares for the granular electorate view. */
export interface GranularCandidateShare {
  /** Player's projected share of this cell (0–1). */
  you: number;
  /** Opponents' projected shares of this cell. */
  opponents: Array<{ id: string; name: string; share: number }>;
  /** Undecided voters in this cell (0–1). */
  undecided: number;
}

/** Additive granular payload attached to poll results when the flag is on. */
export interface GranularPollPayload {
  /** Ordered partition dimension names (e.g. ["race","age","education","wealth"]). */
  dims: string[];
  /** Display labels for each dimension so the client needs no country knowledge. */
  dimLabels: Record<string, string>;
  /** Cross-product Layer-1 electorate cells, pruned and sorted by share. */
  cells: GenericGranularCell[];
  /** Per-cell candidate vote shares keyed by cell id. */
  candidateShares: Record<string, GranularCandidateShare>;
}

/** Candidate inputs needed to compute per-cell appeal. */
export interface GranularPollCandidate {
  candidateId: string;
  party?: string;
  name: string;
  economicPosition: number;
  socialPosition: number;
  favorability?: number;
  bucketApprovals?: Record<string, number>;
  /** Vote-engine NPC general-election penalty; granular polls always include a player. */
  isNPP?: boolean;
  politicalInfluence: number;
  nationalInfluence?: number;
}

/** Player + opponent inputs for {@link buildGranularPollPayload}. */
export interface GranularPollBuilderInput {
  /** State Layer-1 census config. */
  config: Layer1Config;
  /** Active reset-preset era; selects era-wide demographic positions. */
  era?: EraId;
  /** Region/state id — applies per-state era position overrides when known. */
  stateId?: string;
  /** Player candidate data. */
  character: {
    /** Active electionCandidates._id, needed for multi-seat House tenure. */
    candidateId?: string;
    party?: string;
    economicPosition: number;
    socialPosition: number;
    favorability?: number;
    bucketApprovals?: Record<string, number>;
    politicalInfluence: number;
    nationalInfluence?: number;
  };
  /** Opponent candidates (empty when no active race). */
  opponents: GranularPollCandidate[];
  /** Same officeholder tenure inputs consumed by the vote engine. */
  incumbency?: PersonalStatTenureContext;
  /** Presidential general tallies use national rather than state influence for reach. */
  useNationalInfluenceForReach?: boolean;
  /** Baseline Layer-1 turnout rates by dimension. */
  turnoutRates: Record<GranularDim, Record<string, number>>;
  /**
   * Fully-resolved position table to use instead of deriving one from
   * `era`/`stateId`. Set by the year-driven path, which has already blended
   * the bracketing anchors, carried regional character forward and subtracted
   * checkpoint-owned movement — none of which `resolveGranularPositions` can
   * reproduce from a discrete era id.
   */
  positionsOverride?: Record<GranularDim, Record<string, DemographicPosition>>;
}

/** State-aware inputs for {@link buildGranularPollPayloadForState}. */
export interface GranularPollForStateInput {
  campaign?: CampaignPollProjection;
  /** Country code (e.g. "US", "DE"). */
  countryId: string;
  /** Region/state id (e.g. "CT", "BW"). */
  stateId: string;
  /** Active reset preset; used to resolve the era and the US census bundle. */
  preset?: string;
  /** Optional era override. */
  era?: EraId;
  /**
   * Live in-game year. When set, the census bundle, positions and turnout
   * rates all resolve from the year — the same substrate the vote engines
   * use — instead of from the seed preset.
   */
  year?: number | null;
  /** World `gameState.startingYear` — gates era-checkpoint de-duplication. */
  startingYear?: number | null;
  /** Player candidate data. */
  character: {
    /** Active electionCandidates._id, needed for multi-seat House tenure. */
    candidateId?: string;
    party?: string;
    economicPosition: number;
    socialPosition: number;
    favorability?: number;
    bucketApprovals?: Record<string, number>;
    politicalInfluence: number;
    nationalInfluence?: number;
  };
  /** Opponent candidates (empty when no active race). */
  opponents: GranularPollCandidate[];
  /** Same officeholder tenure inputs consumed by the vote engine. */
  incumbency?: PersonalStatTenureContext;
  /** Presidential general tallies use national rather than state influence for reach. */
  useNationalInfluenceForReach?: boolean;
}

/**
 * Merge era-wide demographic positions with any state-specific overrides
 * authored in the Layer-1 census config. Mirrors the merge used by
 * deriveGroupLeanFromLayer1 and the granularCells test seam.
 */
export function resolveGranularPositions(
  config: Layer1Config,
  era: EraId,
  stateId?: string
): Record<GranularDim, Record<string, DemographicPosition>> {
  // stateId applies per-state era overrides (STATE_POSITION_OVERRIDES, e.g. the
  // 1953 Solid-South/Plains white leans) before the state census positions merge.
  const merged: Record<GranularDim, Record<string, DemographicPosition>> = JSON.parse(
    JSON.stringify(getEraPositions(era, stateId))
  );
  if (config.positions) {
    for (const dim of GRANULAR_DIMENSIONS) {
      const overrides = config.positions[dim];
      if (!overrides) continue;
      for (const [key, pos] of Object.entries(overrides)) {
        merged[dim][key] = pos;
      }
    }
  }
  return merged;
}

/** Convert a raw dimension key into a readable label. First word capitalized,
 *  underscores become spaces; remaining words stay lowercase. */
function prettifyDimName(key: string): string {
  return key
    .split("_")
    .map((word, i) =>
      i === 0 ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word.toLowerCase()
    )
    .join(" ");
}

/** Granular electorate without candidate shares. */
export interface GranularElectorate {
  dims: string[];
  dimLabels: Record<string, string>;
  cells: GenericGranularCell[];
}

function buildUsGranularCells({
  config,
  era,
  stateId,
  turnoutRates,
  positionsOverride,
}: Pick<
  GranularPollBuilderInput,
  "config" | "era" | "stateId" | "turnoutRates" | "positionsOverride"
>): GranularElectorate {
  const positions = positionsOverride ?? resolveGranularPositions(config, era ?? "2019", stateId);
  const usCells = deriveGranularCells(config, positions, turnoutRates);
  const cells: GenericGranularCell[] = usCells.map((cell) => ({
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
  const dims = [...GRANULAR_DIMENSIONS];
  return {
    dims,
    dimLabels: Object.fromEntries(dims.map((d) => [d, prettifyDimName(d)])),
    cells,
  };
}

type ElectorateForStateInput = Pick<
  GranularPollForStateInput,
  "countryId" | "stateId" | "preset" | "era" | "year" | "startingYear"
>;

/** No census exists for this place, as opposed to a fault while deriving it. */
class MissingElectorateError extends Error {}

function buildSingleStateElectorate({
  countryId,
  stateId,
  preset,
  era,
  year,
  startingYear,
}: ElectorateForStateInput): GranularElectorate {
  const resolvedEra =
    era ?? (year != null ? eraIdForYear(year) : eraForPreset(preset ?? DEFAULT_SEED_PRESET));

  if (countryHasFeature("usLib", countryId)) {
    // Year-driven when the era clock is live. A poll that reported a different
    // electorate from the one the vote engines are counting would be worse
    // than no poll, it would be a lie the player can act on.
    const yearSubstrate =
      year != null
        ? getUsSubstrateForYear(stateId, year, { startingYear: startingYear ?? null })
        : null;
    const censusConfig = yearSubstrate?.config ?? getRegionCensusData("US", stateId, preset);
    if (!censusConfig || !("race" in censusConfig)) {
      throw new MissingElectorateError(`US census config not found for state ${stateId}`);
    }
    return buildUsGranularCells({
      config: censusConfig as Layer1Config,
      era: resolvedEra,
      stateId,
      turnoutRates:
        year != null
          ? getUsTurnoutRatesForYear(stateId, year, { startingYear: startingYear ?? null })
          : DEMOGRAPHIC_TURNOUT_RATES,
      positionsOverride: yearSubstrate?.positions,
    });
  }

  const yearModel = year != null ? getCountrySubstrateForYear(countryId, stateId, year) : null;
  const model = yearModel ? null : getCountryLayer1Model(countryId, resolvedEra);
  if (!yearModel && !model) {
    throw new MissingElectorateError(`No Layer-1 model for country ${countryId}`);
  }

  const regionCensus = yearModel?.marginals ?? model?.census[stateId];
  if (!regionCensus) {
    throw new MissingElectorateError(`No census data for ${countryId}.${stateId}`);
  }

  const dimNames = yearModel?.dims ?? model?.dims ?? [];
  const modelPositions =
    yearModel?.positions ?? (model ? regionalElectoratePositions(model, stateId) : {});
  const modelTurnout = yearModel?.turnoutRates ?? model?.turnoutRates ?? {};
  const dims: GenericGranularDimInput[] = dimNames.map((name) => ({
    name,
    marginals: regionCensus[name],
    positions: modelPositions[name],
    turnoutRates: modelTurnout[name],
  }));

  const cells = deriveGranularCellsGeneric({
    dims,
    priors: COUNTRY_PRIORS[countryId] ?? {},
    opts: { pruneFloor: 0.001 },
  });

  return {
    dims: [...dimNames],
    dimLabels: Object.fromEntries(dimNames.map((d) => [d, prettifyDimName(d)])),
    cells,
  };
}

/**
 * The state's Layer-1 electorate cells, the substrate the vote engines count.
 * A macro-region combines its member regions with equal weight, and prefixes
 * each cell id with its member, exactly as the vote engines do.
 * Throws when the country has no census model for the state.
 */
export function buildGranularElectorateForState(
  input: ElectorateForStateInput
): GranularElectorate {
  const { countryId, stateId, preset } = input;
  if (!isRpRegionId(stateId)) return buildSingleStateElectorate(input);

  const members: Array<{ id: string; electorate: GranularElectorate; shareSum: number }> = [];
  for (const id of rpRegionMemberIds(countryId, stateId, preset) ?? []) {
    try {
      const electorate = buildSingleStateElectorate({ ...input, stateId: id });
      const shareSum = electorate.cells.reduce((sum, cell) => sum + Math.max(0, cell.share), 0);
      if (shareSum > 0) members.push({ id, electorate, shareSum });
    } catch (err) {
      if (!(err instanceof MissingElectorateError)) throw err;
    }
  }
  if (members.length === 0) {
    throw new MissingElectorateError(`No census data for ${countryId}.${stateId}`);
  }
  return {
    dims: members[0].electorate.dims,
    dimLabels: members[0].electorate.dimLabels,
    cells: members.flatMap(({ id, electorate, shareSum }) =>
      electorate.cells
        .filter((cell) => cell.share > 0)
        .map((cell) => ({
          ...cell,
          id: `${id}:${cell.id}`,
          share: cell.share / shareSum / members.length,
        }))
    ),
  };
}

/** Shared candidate-share projection for any set of granular cells. */
function computeCandidateShares(
  cells: GenericGranularCell[],
  character: GranularPollBuilderInput["character"],
  opponents: GranularPollCandidate[],
  campaign?: CampaignPollProjection,
  incumbency?: PersonalStatTenureContext,
  useNationalInfluenceForReach = false
): Record<string, GranularCandidateShare> {
  const candidateShares: Record<string, GranularCandidateShare> = {};
  const characterApprovalBuckets = character.bucketApprovals ?? {};
  const opponentApprovalBuckets = new Map(
    opponents.map((opponent) => [opponent.candidateId, opponent.bucketApprovals ?? {}])
  );

  for (const cell of cells) {
    const characterTenureRetention = personalStatTenureRetentionForCandidate(
      { candidateId: character.candidateId ?? "poll-player", partyId: character.party },
      incumbency
    );
    const rawYouAppeal = calcAppeal(
      cell.economicLean,
      cell.socialLean,
      character.economicPosition,
      character.socialPosition,
      0,
      false
    );
    const youAppeal =
      applyCandidatePersonalVoteWeight(
        rawYouAppeal,
        character.favorability,
        useNationalInfluenceForReach ? character.nationalInfluence : character.politicalInfluence,
        characterTenureRetention,
        characterApprovalBuckets,
        cell.buckets
      ) *
      (1 + (campaign?.bonusesByCandidate[campaign.myCandidateId]?.[cell.id] ?? 0));

    const opponentEntries = opponents.map((opp) => {
      const opponentTenureRetention = personalStatTenureRetentionForCandidate(
        { candidateId: opp.candidateId, partyId: opp.party },
        incumbency
      );
      const rawAppeal = calcAppeal(
        cell.economicLean,
        cell.socialLean,
        opp.economicPosition,
        opp.socialPosition,
        0,
        false
      );
      return {
        id: opp.candidateId,
        name: opp.name,
        appeal:
          applyCandidatePersonalVoteWeight(
            rawAppeal,
            opp.favorability,
            useNationalInfluenceForReach ? opp.nationalInfluence : opp.politicalInfluence,
            opponentTenureRetention,
            opponentApprovalBuckets.get(opp.candidateId) ?? {},
            cell.buckets
          ) *
          (opp.isNPP ? NPP_GENERAL_WEIGHT_MULTIPLIER : 1) *
          (1 + (campaign?.bonusesByCandidate[opp.candidateId]?.[cell.id] ?? 0)),
        rawAppeal,
      };
    });

    const bestOpponentRawAppeal = opponentEntries.length
      ? Math.max(...opponentEntries.map((o) => o.rawAppeal))
      : 0;
    const undecided = Math.max(0.04, 0.16 - Math.abs(rawYouAppeal - bestOpponentRawAppeal) / 220);

    const totalAppeal = youAppeal + opponentEntries.reduce((s, o) => s + o.appeal, 0);
    const decidedPool = 1 - undecided;

    candidateShares[cell.id] = {
      you: totalAppeal > 0 ? (youAppeal / totalAppeal) * decidedPool : decidedPool,
      opponents: opponentEntries.map((o) => ({
        id: o.id,
        name: o.name,
        share: totalAppeal > 0 ? (o.appeal / totalAppeal) * decidedPool : 0,
      })),
      undecided,
    };
  }

  return candidateShares;
}

/**
 * Build the additive granular poll payload from a raw US Layer-1 config.
 *
 * Derives Layer-1 cross-product cells and projects candidate shares per cell
 * using the election engine's shared approval scalar and the poll's positional
 * appeal formula. The payload is pure and has no side effects so it can be unit
 * tested without a database.
 */
export function buildGranularPollPayload({
  config,
  era = "2019",
  stateId,
  character,
  opponents,
  incumbency,
  useNationalInfluenceForReach,
  turnoutRates,
  positionsOverride,
}: GranularPollBuilderInput): GranularPollPayload {
  const { dims, dimLabels, cells } = buildUsGranularCells({
    config,
    era,
    stateId,
    turnoutRates,
    positionsOverride,
  });
  const candidateShares = computeCandidateShares(
    cells,
    character,
    opponents,
    undefined,
    incumbency,
    useNationalInfluenceForReach
  );

  return { dims, dimLabels, cells, candidateShares };
}

/**
 * Fold cells that describe the same voter group in different member regions into
 * one row. Every figure is weighted by electorate share after shares are
 * projected per region, so toplines and segment totals do not change.
 */
function mergeCellsByBuckets(
  dims: string[],
  cells: GenericGranularCell[],
  candidateShares: Record<string, GranularCandidateShare>
): Pick<GranularPollPayload, "cells" | "candidateShares"> {
  const groups = new Map<string, GenericGranularCell[]>();
  for (const cell of cells) {
    const id = dims.map((dim) => cell.buckets[dim]).join("|");
    const group = groups.get(id);
    if (group) group.push(cell);
    else groups.set(id, [cell]);
  }
  const mergedShares: Record<string, GranularCandidateShare> = {};
  const mergedCells = [...groups].map(([id, group]) => {
    const share = group.reduce((sum, cell) => sum + cell.share, 0);
    const average = (value: (cell: GenericGranularCell) => number) =>
      group.reduce((sum, cell) => sum + cell.share * value(cell), 0) / share;
    mergedShares[id] = {
      you: average((cell) => candidateShares[cell.id].you),
      opponents: candidateShares[group[0].id].opponents.map((opponent, index) => ({
        ...opponent,
        share: average((cell) => candidateShares[cell.id].opponents[index].share),
      })),
      undecided: average((cell) => candidateShares[cell.id].undecided),
    };
    return {
      id,
      buckets: group[0].buckets,
      share,
      economicLean: average((cell) => cell.economicLean),
      socialLean: average((cell) => cell.socialLean),
      turnout: average((cell) => cell.turnout),
    };
  });
  mergedCells.sort((a, b) => b.share - a.share);
  return { cells: mergedCells, candidateShares: mergedShares };
}

/**
 * Build the additive granular poll payload from a country/state id.
 *
 * Supports both the US Layer-1 census path (resolved via preset) and any
 * country with a CountryLayer1Model. The returned cells are dimension-agnostic
 * so the panel can render any model without country-specific knowledge.
 */
export function buildGranularPollPayloadForState({
  countryId,
  stateId,
  preset,
  era,
  year,
  startingYear,
  character,
  opponents,
  campaign,
  incumbency,
  useNationalInfluenceForReach,
}: GranularPollForStateInput): GranularPollPayload {
  if (campaign) {
    const dims = [...new Set(campaign.cells.flatMap((cell) => Object.keys(cell.buckets)))];
    return {
      dims,
      dimLabels: Object.fromEntries(dims.map((dim) => [dim, prettifyDimName(dim)])),
      cells: campaign.cells.map(({ identities: _identities, ...cell }) => cell),
      candidateShares: computeCandidateShares(
        campaign.cells,
        character,
        opponents,
        campaign,
        incumbency,
        useNationalInfluenceForReach
      ),
    };
  }
  const { dims, dimLabels, cells } = buildGranularElectorateForState({
    countryId,
    stateId,
    preset,
    era,
    year,
    startingYear,
  });
  const candidateShares = computeCandidateShares(
    cells,
    character,
    opponents,
    undefined,
    incumbency,
    useNationalInfluenceForReach
  );

  if (!isRpRegionId(stateId)) return { dims, dimLabels, cells, candidateShares };
  return { dims, dimLabels, ...mergeCellsByBuckets(dims, cells, candidateShares) };
}
