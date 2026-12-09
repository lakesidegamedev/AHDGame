import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { parseJsonBody } from "@/lib/api/validate";
import { ELECTION_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { logRequest } from "@/lib/api/requestLog";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { statePartyEnterSchema } from "@/lib/api/schemas/elections";
import { validateStatePartyElectionAccess } from "@/lib/utils/statePartyElectionValidation";
import {
  notifyCandidacyDeclared,
  POSITION_LABELS,
  ALL_POSITIONS,
} from "@/lib/elections/party/statePartyElections";
import { isInNewCharacterCooldown } from "@/lib/auth/newCharacterCooldown";
import type { StatePartyCandidate, StatePartyElection } from "@/lib/db/types/statePartyElection";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGameTime } from "@/lib/time/gameTime";
import { hasTurnBackedWindowClosed } from "@/lib/time/turnBackedWindow";
import {
  getLeadershipEligibility,
  getPartyTenure,
  STATE_LEADERSHIP_RELOCATION_DELAY_TURNS,
} from "@/lib/parties/leadershipTenure";
import { isActiveStatePartyCandidateDuplicateKey } from "@/lib/elections/duplicateKey";
import { CANONICAL_VOTING_ELECTION_SORT } from "@/lib/elections/canonicalVotingElection";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { statePartyCandidatesCollection } from "@/lib/db/repositories/statePartyCandidates";
import { statePartyElectionsCollection } from "@/lib/db/repositories/statePartyElections";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

// POST /api/country/[code]/region/[id]/party/[partyId]/election/enter — Enter or withdraw from a state party leadership election
// Auth: requireAuthWithCharacter (via validateStatePartyElectionAccess)
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  const start = Date.now();
  const path = new URL(request.url).pathname;
  try {
    const { code, id, partyId: routePartyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const resolvedStateId = id;

    const parsed = await parseJsonBody(request, statePartyEnterSchema);
    if (!parsed.success) {
      logRequest("POST", path, parsed.status, Date.now() - start);
      return errorResponse(parsed.status, parsed.error);
    }
    const { position, withdraw } = parsed.data;

    const validation = await validateStatePartyElectionAccess(
      resolvedStateId,
      countryId,
      routePartyId,
      position
    );
    if (!validation.success) return validation.response;

    const { character, election, stateId, partyId } = validation;
    const gameTime = await getGameTime();

    const limit = checkRateLimit(
      `election:${character.userId.toString()}`,
      ELECTION_LIMITS.maxRequests,
      ELECTION_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const db = await getDb();
    const now = new Date(gameTime.effectiveNow);

    // Founding elections (pre-iteration) waive the 24h new-character cooldown,
    // party-tenure gate, and relocation delay — same posture as national
    // founding chair races — so brand-new players can seat state leadership.
    if (!election.founding) {
      // 24h new-character cooldown on state leadership actions.
      const userDoc = await usersCollection<Document>(db).findOne(
        { _id: character.userId },
        { projection: { createdAt: 1 } }
      );
      const cooldown = isInNewCharacterCooldown({
        userCreatedAt: userDoc?.createdAt ?? new Date(0),
        characterCreatedAt: character.createdAt,
        partyJoinedAt: character.partyJoinedAt,
        includePartyJoinedAt: false,
      });
      if (cooldown.blocked) {
        logRequest("POST", path, 403, Date.now() - start);
        return errorResponse(
          403,
          "New characters can't participate in party leadership for 24 hours. Try again later.",
          { extra: { unblockAt: cooldown.unblockAt.toISOString() } }
        );
      }

      // Minimum party tenure before standing for state leadership (leadershipTenure.ts).
      // Canonical `partyId` from the validator, not `routePartyId` — the raw
      // path segment may be "07" where the stored party id is "7".
      const tenure = getLeadershipEligibility(character, gameTime.currentTurn, partyId);
      if (!tenure.eligible) {
        logRequest("POST", path, 403, Date.now() - start);
        return errorResponse(
          403,
          `You must be a member of this party for ${tenure.turnsRemaining} more turn${tenure.turnsRemaining === 1 ? "" : "s"} before you can run for leadership.`,
          { extra: { turnsRemaining: tenure.turnsRemaining } }
        );
      }

      // Relocation delay: recent movers can't immediately contest a new
      // state's party leadership (ticket #949).
      const relocTenure = getPartyTenure(
        character.lastRelocatedTurn,
        gameTime.currentTurn,
        STATE_LEADERSHIP_RELOCATION_DELAY_TURNS
      );
      if (!relocTenure.eligible) {
        logRequest("POST", path, 403, Date.now() - start);
        return errorResponse(
          403,
          `You recently relocated. You can run for state party leadership in ${relocTenure.turnsRemaining} more turn${relocTenure.turnsRemaining === 1 ? "" : "s"}.`,
          { extra: { turnsRemaining: relocTenure.turnsRemaining } }
        );
      }
    }

    const existingCandidate = await statePartyCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: character._id,
    });

    if (withdraw) {
      if (!existingCandidate || existingCandidate.status === "withdrawn") {
        logRequest("POST", path, 400, Date.now() - start);
        return errorResponse(400, "You are not an active candidate in this election");
      }
      await statePartyCandidatesCollection(db).updateOne(
        { _id: existingCandidate._id },
        { $set: { status: "withdrawn", withdrawnAt: now } }
      );
      logRequest("POST", path, 200, Date.now() - start);
      return NextResponse.json({
        success: true,
        message: `You have withdrawn from the ${POSITION_LABELS[position]} race`,
      });
    }

    const otherPositions = ALL_POSITIONS.filter((otherPosition) => otherPosition !== position);
    const otherElections = await statePartyElectionsCollection(db)
      .find(
        { stateId, partyId, position: { $in: otherPositions }, status: "voting" },
        {
          sort: CANONICAL_VOTING_ELECTION_SORT,
          projection: { _id: 1, position: 1, endTurn: 1 },
        }
      )
      .toArray();
    const canonicalElections = new Map<StatePartyElection["position"], StatePartyElection>();
    for (const otherElection of otherElections) {
      // The first row in canonical order owns the position, even if its window has closed.
      if (!canonicalElections.has(otherElection.position)) {
        canonicalElections.set(otherElection.position, otherElection);
      }
    }
    const openElections = otherPositions
      .map((otherPosition) => canonicalElections.get(otherPosition))
      .filter(
        (otherElection): otherElection is StatePartyElection =>
          !!otherElection &&
          !hasTurnBackedWindowClosed(otherElection, gameTime.currentTurn, gameTime.effectiveNow)
      );

    if (openElections.length > 0) {
      const activeCandidates = await statePartyCandidatesCollection(db)
        .find(
          {
            electionId: { $in: openElections.map((otherElection) => otherElection._id) },
            characterId: character._id,
            status: "active",
          },
          { projection: { electionId: 1 } }
        )
        .toArray();
      const activeElectionIds = new Set(
        activeCandidates.map((candidate) => String(candidate.electionId))
      );
      const conflict = openElections.find((otherElection) =>
        activeElectionIds.has(String(otherElection._id))
      );
      if (conflict) {
        logRequest("POST", path, 400, Date.now() - start);
        return errorResponse(
          400,
          `You are already running for ${POSITION_LABELS[conflict.position]}. Withdraw first.`
        );
      }
    }

    if (existingCandidate) {
      if (existingCandidate.status === "active") {
        logRequest("POST", path, 400, Date.now() - start);
        return errorResponse(400, "You are already a candidate in this election");
      }
      // Re-enter
      await statePartyCandidatesCollection(db).updateOne(
        { _id: existingCandidate._id },
        { $set: { status: "active", enteredAt: now }, $unset: { withdrawnAt: "" } }
      );
      logRequest("POST", path, 200, Date.now() - start);
      return NextResponse.json({
        success: true,
        message: `You have re-entered the race for ${POSITION_LABELS[position]}`,
      });
    }

    const newCandidate: Omit<StatePartyCandidate, "_id"> = {
      electionId: election._id,
      characterId: character._id,
      characterName: character.name,
      stateId,
      partyId,
      countryId,
      position,
      enteredAt: now,
      status: "active",
    };

    try {
      await statePartyCandidatesCollection<Document>(db).insertOne(newCandidate);
    } catch (error) {
      if (isActiveStatePartyCandidateDuplicateKey(error)) {
        const activeCandidate = await statePartyCandidatesCollection(db).findOne({
          stateId,
          partyId,
          characterId: character._id,
          status: "active",
        });

        if (activeCandidate?.electionId.equals(election._id)) {
          logRequest("POST", path, 400, Date.now() - start);
          return errorResponse(400, "You are already a candidate in this election");
        }

        if (activeCandidate) {
          logRequest("POST", path, 400, Date.now() - start);
          return errorResponse(
            400,
            `You are already running for ${POSITION_LABELS[activeCandidate.position]}. Withdraw first.`
          );
        }
      }

      throw error;
    }

    // Notify other party members
    await notifyCandidacyDeclared(
      stateId,
      partyId,
      countryId,
      position,
      character.name,
      character._id
    );

    logRequest("POST", path, 200, Date.now() - start);
    return NextResponse.json({
      success: true,
      message: `You have entered the race for ${POSITION_LABELS[position]}`,
    });
  } catch (error) {
    logRequest("POST", path, 500, Date.now() - start);
    return handleRouteError(error);
  }
}
