import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { isSameCountry } from "@/lib/api/sameCountry";
import { makeLegStep } from "@/lib/db/nonAtomicMoneyFlow";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import {
  executePresidentialStateFocusMove,
  validatePresidentialFocusRequest,
} from "@/lib/elections/executeStateFocusMove";
import { isCampaignUpgradeGeneralPhase } from "@/lib/elections/phases";
import { getGameTime } from "@/lib/time/gameTime";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/elections/[id]/running-mate/travel - Moves the ticket's running-mate surrogate campaign focus to a target state.
// Auth: requireAuthWithCharacter (must be the ticket's running mate)
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const validated = await validatePresidentialFocusRequest(
      request,
      params,
      "Running-mate travel is only available in presidential races"
    );
    if (!validated.ok) return validated.response;

    const { db, stateId, preset, election, character, isAdmin } = validated.data;
    const gameTime = await getGameTime();
    if (!isCampaignUpgradeGeneralPhase(election, gameTime.currentTurn, gameTime)) {
      return errorResponse(
        400,
        "Running-mate surrogate travel opens once the general election begins"
      );
    }

    if (!isAdmin && !isSameCountry(character, election)) {
      return errorResponse(403, "You cannot campaign for a ticket in another country");
    }

    const candidate = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      runningMateId: character._id,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(403, "You are not the running mate on any ticket in this election");
    }
    if (candidate.campaignSuspended) {
      return errorResponse(400, "Suspended campaigns cannot change travel focus");
    }

    const campaign = await campaignsCollection(db).findOne(
      {
        electionId: election._id,
        candidateId: candidate.characterId,
        status: { $ne: "archived" },
      },
      { projection: { _id: 1 } }
    );
    if (!campaign) {
      return errorResponse(404, "Ticket campaign not found");
    }

    const previousFilter = candidate.runningMateTravelState
      ? { runningMateTravelState: candidate.runningMateTravelState }
      : { runningMateTravelState: { $in: [null] } };

    const stateLabel = formatRaceRegion(stateId, (election.countryId ?? "US") as CountryId);
    const campaigns = campaignsCollection(db);
    return await executePresidentialStateFocusMove({
      request,
      db,
      character,
      candidate,
      election,
      stateId,
      preset,
      flowKind: "rm-travel",
      stepName: "rm-travel-state",
      stateField: "runningMateTravelState",
      alreadyMessage: "The running mate is already campaigning in this state",
      insufficientPrefix: `Not enough actions. Travel to ${stateLabel}`,
      conflictMessage: "The ticket's surrogate travel state changed. Please refresh and try again.",
      successMessage: `Running mate now campaigning in ${stateLabel}`,
      phase: "general",
      previousFilter,
      candidateSet: (now) => ({ runningMateTravelState: stateId, runningMateTraveledAt: now }),
      checkExtraPrecondition: async (recovering) => {
        if (recovering) return null;
        const poolAvailable = await campaigns.findOne(
          { _id: campaign._id, runningMateSurrogateActionsRemaining: { $gte: 1 } },
          { projection: { _id: 1 } }
        );
        return poolAvailable
          ? null
          : errorResponse(409, "No running-mate surrogate actions remaining today.");
      },
      extraPreSteps: (flowKey, now) => [
        makeLegStep(flowKey, {
          name: "surrogate-pool",
          collection: campaigns,
          docId: campaign._id,
          field: "runningMateSurrogateActionsRemaining",
          delta: -1,
          minBalance: 1,
          set: { updatedAt: now },
        }),
      ],
      onExtraStepError: () =>
        errorResponse(409, "No running-mate surrogate actions remaining today."),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
