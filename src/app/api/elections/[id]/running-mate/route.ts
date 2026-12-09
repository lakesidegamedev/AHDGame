/**
 * POST /api/elections/[id]/running-mate
 * Invite a running mate (VP) for a presidential candidate. Only the candidate can name their own running mate.
 * Running mates must be eligible player characters from the same country and cannot be the current President.
 * Naming a player sends an invitation; they join the slate only once they accept.
 * Clearing removes both the running mate and any open invitation.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { z } from "zod";
import type { Character } from "@/lib/db/types/character";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { User } from "@/lib/db/types/user";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import { hasReachedExecutiveTermLimit } from "@/lib/elections/executiveTermLimits";
import { isSameCountry } from "@/lib/api/sameCountry";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { usersCollection } from "@/lib/db/repositories/users";
import { inviteRunningMate } from "@/lib/elections/runningMateInvitations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * Determines if the given ID is a seatId (e.g., "US-president") or an ObjectId.
 */
function isSeatId(id: string): boolean {
  if (isHexObjectIdString(id)) return false;
  const parts = id.split("-");
  if (parts.length < 2) return false;
  if (!/^[A-Z]{2}$/i.test(parts[0])) return false;
  return true;
}

// POST /api/elections/[id]/running-mate — Sets or clears the running mate for the authenticated presidential candidate.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const { user } = auth;
    const character = user.character;

    const rateLimit = checkRateLimit(`api/elections/[id]/running-mate:${user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id: electionId } = await params;
    const parsed = await parseJsonBody(
      request,
      z.object({
        runningMateId: z
          .union([schemas.objectId, z.literal("")])
          .nullish()
          .transform((v) => (v === "" ? null : v)),
      })
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const runningMateId = parsed.data.runningMateId;

    const db = await getDb();

    // Resolve election by seatId or ObjectId
    let election: Election | null = null;
    if (isSeatId(electionId)) {
      election = await electionsCollection(db).findOne({
        seatId: electionId,
        status: { $in: ["active", "upcoming"] },
      });
    } else {
      let electionObjectId: ObjectId;
      try {
        electionObjectId = new ObjectId(electionId);
      } catch {
        return errorResponse(400, "Invalid election ID");
      }
      election = await electionsCollection(db).findOne({ _id: electionObjectId });
    }
    if (!election || election.electionType !== "president") {
      return errorResponse(400, "Not a presidential election");
    }

    if (election.status !== "active" && election.status !== "upcoming") {
      return errorResponse(400, "Election is not active");
    }

    const myCandidate = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: character._id,
      status: "active",
    });
    if (!myCandidate) {
      return errorResponse(403, "You are not a candidate in this election");
    }

    if (countryHasFeature("ruApi", election.countryId) && election.russianPresidentialRound) {
      const game = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      );
      if (
        myCandidate.russianTicketLocked ||
        election.russianPresidentialRound.round === 2 ||
        !Number.isSafeInteger(game?.currentTurn) ||
        !Number.isSafeInteger(election.primaryEndTurn) ||
        game!.currentTurn >= election.primaryEndTurn!
      )
        return errorResponse(
          409,
          "The registered Russian presidential ticket cannot change after filing closes."
        );
    }

    if (runningMateId === null || runningMateId === undefined || runningMateId === "") {
      const changed = await electionCandidatesCollection(db).updateOne(
        {
          _id: myCandidate._id,
          ...(election.russianPresidentialRound ? { russianTicketLocked: { $ne: true } } : {}),
        },
        {
          $unset: { runningMateId: "", pendingRunningMateId: "", pendingRunningMateInvitedAt: "" },
          $set: { updatedAt: new Date() },
        }
      );
      if (election.russianPresidentialRound && changed.matchedCount !== 1)
        return errorResponse(409, "The Russian ticket was locked while you were editing it.");
      return NextResponse.json({
        success: true,
        message: "Running mate cleared.",
      });
    }

    let runningMateObjectId: ObjectId;
    try {
      runningMateObjectId = new ObjectId(runningMateId);
    } catch {
      return errorResponse(400, "Invalid running mate ID");
    }

    const electionCountry = (election.countryId ?? COUNTRY_CONFIGS.US.id) as CountryId;
    const countryConfig = getCountryConfig(electionCountry);

    const currentPresident = await electedOfficialsCollection(db).findOne({
      ...getExecutiveOfficialFilter(electionCountry, "president"),
      characterId: { $ne: null },
    });
    if (currentPresident?.characterId?.equals(runningMateObjectId)) {
      return errorResponse(400, "The current President cannot be a running mate");
    }

    const runningMateChar = await charactersCollection(db).findOne(
      { _id: runningMateObjectId },
      {
        projection: {
          _id: 1,
          userId: 1,
          name: 1,
          countryId: 1,
          federationPendingResidenceId: 1,
          careerHistory: 1,
          executiveTermsServed: 1,
        },
      }
    );
    if (!runningMateChar) {
      return errorResponse(404, "Running mate character not found");
    }
    if (!runningMateChar.userId || runningMateChar.federationPendingResidenceId !== undefined) {
      return errorResponse(400, "That character is not eligible to be selected as running mate");
    }

    const runningMateUser = await usersCollection(db).findOne(
      { _id: runningMateChar.userId },
      { projection: { _id: 1, isBanned: 1 } }
    );
    if (!runningMateUser || runningMateUser.isBanned) {
      return errorResponse(400, "That character is not eligible to be selected as running mate");
    }

    if (runningMateChar._id.equals(character._id)) {
      return errorResponse(400, "You cannot select yourself as running mate");
    }

    if (!isSameCountry(runningMateChar, { countryId: electionCountry })) {
      return errorResponse(400, "Your running mate must be from the same country");
    }

    if (
      countryConfig.executiveTermLimit?.blocksRunningMateSelection &&
      hasReachedExecutiveTermLimit(runningMateChar, electionCountry)
    ) {
      return errorResponse(
        400,
        "That character has already served the maximum number of presidential terms and cannot be selected as Vice President."
      );
    }

    // A candidate who suspended their own campaign to endorse is allowed to be a
    // running mate; only a genuinely-active (non-suspended) candidate is blocked.
    const isAlreadyCandidate = await electionCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: runningMateObjectId,
      status: "active",
      campaignSuspended: { $ne: true },
    });
    if (isAlreadyCandidate) {
      return errorResponse(400, "That character is already a candidate in this election");
    }

    if (myCandidate.runningMateId?.equals(runningMateObjectId)) {
      return NextResponse.json({
        success: true,
        message: `${runningMateChar.name} is already your running mate.`,
        electionType: election.electionType,
        phase: "general",
      });
    }

    // Nobody joins a slate unasked: record an invitation the player must accept.
    const invited = await inviteRunningMate(db, {
      electionId: election._id,
      nomineeCandidateId: myCandidate._id,
      nomineeName: character.name,
      invitee: {
        _id: runningMateChar._id,
        userId: runningMateChar.userId,
        name: runningMateChar.name,
      },
      guard: election.russianPresidentialRound ? { russianTicketLocked: { $ne: true } } : undefined,
    });

    if (election.russianPresidentialRound && !invited)
      return errorResponse(409, "The Russian ticket was locked while you were editing it.");
    return NextResponse.json({
      success: true,
      pending: true,
      message: `Invitation sent. ${runningMateChar.name} joins your ticket once they accept.`,
      electionType: election.electionType,
      phase: "general",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
