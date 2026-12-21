import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import {
  executePresidentialStateFocusMove,
  validatePresidentialFocusRequest,
} from "@/lib/elections/executeStateFocusMove";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/elections/[id]/travel - Moves the authenticated presidential candidate's campaign focus to a target state.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const validated = await validatePresidentialFocusRequest(
      request,
      params,
      "Travel is only available in presidential races"
    );
    if (!validated.ok) return validated.response;

    const { db, stateId, preset, election, character } = validated.data;
    const candidate = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: character._id,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(403, "You are not an active candidate in this election");
    }
    if (candidate.campaignSuspended) {
      return errorResponse(400, "Suspended campaigns cannot change travel focus");
    }

    const previousFilter = candidate.travelState
      ? { travelState: candidate.travelState }
      : { travelState: { $exists: false } };

    return await executePresidentialStateFocusMove({
      request,
      db,
      character,
      candidate,
      election,
      stateId,
      preset,
      flowKind: "travel",
      stepName: "travel-state",
      stateField: "travelState",
      alreadyMessage: "You are already campaigning in this state",
      insufficientPrefix: `Not enough actions. Travel to ${stateId}`,
      conflictMessage: "Your campaign travel state changed. Please refresh and try again.",
      successMessage: `Now campaigning in ${stateId}`,
      phase: "general",
      previousFilter,
      candidateSet: (now) => ({ travelState: stateId, traveledAt: now }),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
