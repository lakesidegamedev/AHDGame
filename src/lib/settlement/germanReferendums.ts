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
        !Number.isFinite(member.population) || member.population <= 0 || !member.cohorts.length
    )
  )
    throw new Error("Each Germany needs a complete electorate snapshot");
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
  if (currentTurn < window.closesTurn) return null;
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
