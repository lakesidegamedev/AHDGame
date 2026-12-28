import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import {
  executePresidentialStateFocusMove,
  validatePresidentialFocusRequest,
} from "@/lib/elections/executeStateFocusMove";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { getGameTime } from "@/lib/time/gameTime";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/elections/[id]/primary-campaign - Set the authenticated presidential candidate's campaigning state during the primary phase.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const validated = await validatePresidentialFocusRequest(
      request,
      params,
      "Primary campaigning is only available in presidential races"
    );
    if (!validated.ok) return validated.response;

    const { db, stateId, preset, election, character } = validated.data;
    const gameTime = await getGameTime();
    if (isPrimaryEnded(election, gameTime.currentTurn, gameTime)) {
      return errorResponse(400, "Primary campaigning is only available during the primary phase");
    }

    const candidate = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: character._id,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(403, "You are not an active candidate in this election");
    }
    if (candidate.campaignSuspended) {
      return errorResponse(400, "Suspended campaigns cannot change primary campaign state");
    }

    const previousFilter = candidate.primaryCampaignState
      ? { primaryCampaignState: candidate.primaryCampaignState }
      : { primaryCampaignState: { $exists: false } };

    const stateLabel = formatRaceRegion(stateId, (election.countryId ?? "US") as CountryId);
    return await executePresidentialStateFocusMove({
      request,
      db,
      character,
      candidate,
      election,
      stateId,
      preset,
      flowKind: "primary",
      stepName: "primary-campaign-state",
      stateField: "primaryCampaignState",
      alreadyMessage: "You are already campaigning in this state",
      insufficientPrefix: `Not enough actions. Primary campaigning in ${stateLabel}`,
      conflictMessage: "Your primary campaign state changed. Please refresh and try again.",
      successMessage: `Now campaigning in ${stateLabel} during the primary`,
      phase: "primary",
      previousFilter,
      // Reset ticks when moving so in-state accumulation restarts cleanly.
      candidateSet: (now) => ({
        primaryCampaignState: stateId,
        primaryCampaignedAt: now,
        primaryCampaignTicks: 0,
      }),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
