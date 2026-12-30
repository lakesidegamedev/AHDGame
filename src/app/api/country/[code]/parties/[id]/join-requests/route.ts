import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, badRequest, forbidden, notFound, errorResponse } from "@/lib/api/errors";
import { createNotification } from "@/lib/notifications";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import type { PoliticalParty } from "@/lib/db/types/party";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { canActAsChair } from "@/lib/parties/actingChair";
import { applyCharacterPartyJoin } from "@/lib/parties/applyCharacterPartyJoin";
import { canCharacterJoinParty } from "@/lib/parties/partyFrontier";
import { isPermanentlyBannedFromParty } from "@/lib/parties/rules/memberExpulsion";
import { getPartySwitchCooldown } from "@/lib/parties/antiAbuseGuards";
import { isSameCountry } from "@/lib/api/sameCountry";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

const bodySchema = z.object({
  action: z.enum(["accept", "decline"]),
  characterId: z.string().refine((v) => ObjectId.isValid(v), "Invalid character id"),
});

// POST /api/country/[code]/parties/[id]/join-requests — accept or decline a
// pending join request on an approval-gated party (suggestion #72).
// Auth: requireAuthWithCharacter, must be party chair (or acting vice-chair).
// Errors: 400, 401, 403, 404, 429
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/join-requests:${authResult.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const { character } = authResult.user;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { action } = parsed.data;
    const requesterId = new ObjectId(parsed.data.characterId);

    const db = await getDb();

    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) {
      throw notFound("Party not found.");
    }

    // Only the party chair (or acting vice-chair when the seat is vacant) may
    // resolve join requests — same authority check as every other chair action.
    if (!canActAsChair(party, character._id)) {
      throw forbidden(
        "Only the party chair (or acting vice-chair) can accept or decline join requests."
      );
    }

    // The character must have a pending request on this party.
    const hasRequest = (party.pendingJoinRequests ?? []).some((r) =>
      r.characterId.equals(requesterId)
    );
    if (!hasRequest) {
      throw badRequest("That character does not have a pending join request for this party.");
    }

    const now = new Date();

    // Helper to drop the request (used by every terminal branch below).
    const removeRequest = () =>
      politicalPartiesCollection(db).updateOne(
        { _id: party._id },
        { $pull: { pendingJoinRequests: { characterId: requesterId } }, $set: { updatedAt: now } }
      );

    const requester = await charactersCollection(db).findOne(
      { _id: requesterId },
      {
        projection: {
          _id: 1,
          userId: 1,
          name: 1,
          countryId: 1,
          party: 1,
          partyJoinedAt: 1,
          homeState: 1,
        },
      }
    );

    if (action === "decline") {
      await removeRequest();
      if (requester) {
        await createNotification({
          userId: requester.userId,
          type: "party_join_declined",
          title: `Join Request Declined: ${party.name}`,
          message: `Your request to join the ${party.name} was declined.`,
          metadata: { partyId: party.sequentialId, partyName: party.name, countryId },
        });
      }
      return NextResponse.json({ success: true, message: "Join request declined." });
    }

    // action === "accept"
    // Stale-request cleanup: the character may have been deleted, or moved to a
    // different country, since asking to join. Drop the request and stop.
    if (!requester || !isSameCountry(requester, party)) {
      await removeRequest();
      return NextResponse.json({
        success: true,
        message: "That character is no longer eligible to join; the request was removed.",
      });
    }

    // Already a member of this party — nothing to do beyond clearing the request.
    if (requester.party === String(party.sequentialId)) {
      await removeRequest();
      return NextResponse.json({ success: true, message: "That character is already a member." });
    }

    // Stale request: the character joined a different party after filing. The
    // request records intent at that moment, so accepting it later would switch
    // them without a fresh request (applying the switch backlash and withdrawing
    // any candidacy filed since). Drop it instead of moving the character.
    const pendingRequest = (party.pendingJoinRequests ?? []).find((r) =>
      r.characterId.equals(requesterId)
    );
    if (
      pendingRequest?.requestedAt &&
      requester.partyJoinedAt &&
      requester.party &&
      requester.party !== "independent" &&
      new Date(requester.partyJoinedAt).getTime() >
        new Date(pendingRequest.requestedAt).getTime()
    ) {
      await removeRequest();
      return NextResponse.json({
        success: true,
        message:
          "That character joined another party after requesting; the stale request was removed.",
      });
    }

    // Switch cooldown: the self-join route enforces the 24h party-switch cooldown
    // when the player files. Enforce it here too, or a chair can accept a request
    // filed before the player's latest switch and force a move inside the window.
    if (!authResult.user.isAdmin) {
      const switchCooldown = getPartySwitchCooldown(requester, now);
      if (!switchCooldown.ok) {
        return errorResponse(429, switchCooldown.error);
      }
    }

    // Permanent expulsion ban: leadership must lift the ban explicitly before
    // accepting a join request from an expelled member.
    if (isPermanentlyBannedFromParty(party.expelledMembers, requesterId)) {
      return errorResponse(
        400,
        "That character is banned from this party. Lift their ban before accepting a join request."
      );
    }

    // Growth frontier: re-checked at ACCEPT time, not only when the request was
    // filed. The party's frontier can shrink in between if members leave or NPPs
    // retire. The pending request is deliberately left in place rather than
    // removed: a frontier can grow back, so the leader should be able to retry.
    // This differs from the stale-character cleanup above, where the requester
    // can never become eligible again.
    const frontierCheck = await canCharacterJoinParty(db, requester, party, countryId);
    if (!frontierCheck.ok) {
      return errorResponse(400, frontierCheck.error);
    }

    const currentTurn = await getCurrentTurn(db);

    // Apply the membership move via the shared join path so the approved join
    // runs the exact same side effects as an immediate join. A leader is
    // approving, so never auto-promote the newcomer to a vacant chair seat.
    await applyCharacterPartyJoin({
      db,
      character: requester,
      party,
      countryId,
      currentTurn,
      now,
      autoChairWhenVacant: false,
      skipGeographyCheck: authResult.user.isAdmin === true,
      actor: character,
      actorRole: "chair",
    });

    await removeRequest();

    await createNotification({
      userId: requester.userId,
      type: "party_join_accepted",
      title: `Join Request Accepted: ${party.name}`,
      message: `You have been accepted into the ${party.name}.`,
      metadata: { partyId: party.sequentialId, partyName: party.name, countryId },
    });

    return NextResponse.json({ success: true, message: `${requester.name} has joined the party.` });
  } catch (error) {
    return handleRouteError(error);
  }
}
