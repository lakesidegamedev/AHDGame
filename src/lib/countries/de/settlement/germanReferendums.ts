import {
  CAMPAIGN_WINDOW_TURNS,
  GG_TURNOUT_MOD_CAP,
  resolveReferendumVote,
} from "@/lib/constants/referendum";
import { makeSeededRng } from "@/lib/events/substrate/rng";
import {
  aggregateYesShare,
  buildReferendumCohorts,
  leanFromUnits,
  type CohortModifier,
} from "@/lib/referendum/cohortEngine";
import { poolCohorts, type PooledCohort } from "@/lib/referendum/rules/pooledElectorate";
import { cohortTurnout } from "@/lib/referendum/rules/cohorts";
import { findGroundGamePreset } from "@/lib/constants/groundGamePresets";
import { applyPresetToModifiers } from "@/lib/referendum/applyPresetToModifiers";

const OPENING_YES_SHARE = 50;

export interface GermanElectorateRegion {
  regionId: string;
  population: number;
  sections: Parameters<typeof buildReferendumCohorts>[0];
}

interface GermanBallotCampaign {
  cohorts: PooledCohort[];
  campaignSpendUnits?: { yes: number; no: number };
  modifiers?: CohortModifier[];
}

export interface GermanReferendumWindow {
  opensTurn: number;
  closesTurn: number;
  west: GermanBallotCampaign;
  east: GermanBallotCampaign;
}

export type GermanReferendumResult = NonNullable<ReturnType<typeof resolveGermanReferendumWindow>>;
export type GermanReferendumRecord =
  | { id: string; status: "campaigning"; window: GermanReferendumWindow }
  | {
      id: string;
      status: "rejected" | "approved_pending_reunification";
      window: GermanReferendumWindow;
      result: GermanReferendumResult;
    };

/** Approval records a result only; it does not actuate a territorial merger. */
export function closeGermanReferendum(
  record: GermanReferendumRecord,
  turn: number
): GermanReferendumRecord {
  if (record.status !== "campaigning") return record;
  const result = resolveGermanReferendumWindow(record.window, record.id, turn);
  if (!result) return record;
  return {
    ...record,
    status: result.passed ? "approved_pending_reunification" : "rejected",
    result,
  };
}

/** Computes the campaign effect only. The caller must atomically debit the
 * ordinary campaign cost and write this result against the current window. */
export function campaignGermanReferendum(input: {
  window: GermanReferendumWindow;
  turn: number;
  electorate: "west" | "east";
  side: "yes" | "no";
  presetId: string;
  target: "whole" | { groupId: string };
}): { ok: true; window: GermanReferendumWindow; actions: number; funds: number } | { ok: false } {
  const { window, turn, electorate, side, target } = input;
  const preset = findGroundGamePreset(input.presetId);
  if (
    !preset ||
    !Number.isSafeInteger(turn) ||
    turn < window.opensTurn ||
    turn >= window.closesTurn ||
    (electorate !== "west" && electorate !== "east") ||
    (side !== "yes" && side !== "no")
  )
    return { ok: false };
  const ballot = window[electorate];
  if (target !== "whole" && !ballot.cohorts.some((cohort) => cohort.groupId === target.groupId))
    return { ok: false };
  const modifiers = applyPresetToModifiers(
    ballot.cohorts,
    ballot.modifiers ?? [],
    preset,
    side,
    target
  );
  return {
    ok: true,
    window: { ...window, [electorate]: { ...ballot, modifiers } },
    actions: preset.actions,
    funds: preset.funds,
  };
}

function snapshotElectorate(regions: readonly GermanElectorateRegion[]): GermanBallotCampaign {
  const members = regions.map((region) => ({
    regionId: region.regionId,
    population: region.population,
    cohorts: buildReferendumCohorts(region.sections, OPENING_YES_SHARE, {}),
  }));
  if (
    !members.length ||
    new Set(members.map((member) => member.regionId)).size !== members.length ||
    members.some(
      (member) =>
        !member.regionId ||
        !Number.isFinite(member.population) ||
        member.population <= 0 ||
        !member.cohorts.length
    )
  )
    throw new Error("Each Germany needs a complete electorate snapshot");
  if (!Number.isFinite(members.reduce((total, member) => total + member.population, 0)))
    throw new Error("Invalid electorate population");
  const cohorts = poolCohorts(members, OPENING_YES_SHARE);
  if (!(cohortTurnout(cohorts, [], GG_TURNOUT_MOD_CAP) > 0))
    throw new Error("The electorate has no eligible turnout");
  return { cohorts };
}

/** Each electorate starts neutral and keeps its own population and turnout. */
export function openGermanReferendumWindow(input: {
  nowTurn: number;
  west: readonly GermanElectorateRegion[];
  east: readonly GermanElectorateRegion[];
}): GermanReferendumWindow {
  const closesTurn = input.nowTurn + CAMPAIGN_WINDOW_TURNS;
  if (
    !Number.isSafeInteger(input.nowTurn) ||
    input.nowTurn < 0 ||
    !Number.isSafeInteger(closesTurn)
  )
    throw new Error("Invalid referendum campaign turn");
  const westRegions = new Set(input.west.map((region) => region.regionId));
  if (input.east.some((region) => westRegions.has(region.regionId)))
    throw new Error("A region cannot belong to both electorates");
  return {
    opensTurn: input.nowTurn,
    closesTurn,
    west: snapshotElectorate(input.west),
    east: snapshotElectorate(input.east),
  };
}

export function resolveGermanReferendumWindow(
  window: GermanReferendumWindow,
  proposalId: string,
  currentTurn: number
) {
  if (!Number.isSafeInteger(currentTurn) || currentTurn < window.closesTurn) return null;
  const count = (campaign: GermanBallotCampaign, side: "west" | "east") => {
    const modifiers = campaign.modifiers ?? [];
    const variance = makeSeededRng(`${proposalId}:${window.closesTurn}:${side}`)();
    const result = resolveReferendumVote({
      yesShare: aggregateYesShare(
        campaign.cohorts,
        modifiers,
        leanFromUnits(campaign.campaignSpendUnits?.yes ?? 0, campaign.campaignSpendUnits?.no ?? 0)
      ),
      varianceRoll: variance * 2 - 1,
    });
    return { ...result, turnout: cohortTurnout(campaign.cohorts, modifiers, GG_TURNOUT_MOD_CAP) };
  };
  const west = count(window.west, "west");
  const east = count(window.east, "east");
  return { west, east, passed: west.passed && east.passed };
}
