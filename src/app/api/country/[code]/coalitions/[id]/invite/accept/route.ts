import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, badRequest, forbidden, notFound, errorResponse } from "@/lib/api/errors";
import { createNotification } from "@/lib/notifications";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { canActAsChair } from "@/lib/parties/actingChair";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { admitPartyToCoalition } from "@/lib/coalitions/admitParty";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";

// POST /api/coalitions/[id]/invite/accept - Accept a coalition invite
export async function POST(
  _request: Request,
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
      `api/country/[code]/coalitions/[id]/invite/accept:${authResult.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const { character } = authResult.user;

    if (!character.party || character.party === "independent") {
      throw badRequest("You must be a member of a party to accept a coalition invite.");
    }

    const db = await getDb();

    // Find coalition
    const coalition = await coalitionsCollection(db).findOne({
      sequentialId: Number(id),
      countryId,
    });
    if (!coalition) {
      throw notFound("Coalition not found.");
    }

    // Find the character's party
    const party = await politicalPartiesCollection(db).findOne(
      {
        sequentialId: Number(character.party),
        countryId,
      },
      {
        projection: {
          _id: 1,
          sequentialId: 1,
          chairId: 1,
          viceChairId: 1,
          regimeStatus: 1,
          coalitionId: 1,
          name: 1,
        },
      }
    );
    if (!party) {
      throw notFound("Your party could not be found.");
    }

    // Caller must be the party chair
    if (!canActAsChair(party, character._id)) {
      throw forbidden(
        "Only the national party chair (or acting vice-chair) can accept a coalition invite."
      );
    }

    // Defense-in-depth: a banned party may not join a coalition. The /invite
    // route already gates the inviter; this is the symmetric guard on the
    // accepting party so a banned party can't accept a stale invite even if
    // its regime status changed after the invite was sent.
    // Runtime governmentType so a post-Stage-4 conversion immediately
    // lifts the banned-party restriction.
    const runtime = await getCountryState(db, countryId);
    if (isBannedParty({ governmentType: runtime.governmentType }, party)) {
      throw forbidden("Banned parties may not join a coalition in this country.");
    }

    // Verify the party has a pending invite from this coalition
    const invite = coalition.pendingInvites.find(
      (inv) => String(inv.partyId) === String(party._id)
    );
    if (!invite) {
      throw badRequest("Your party does not have a pending invite from this coalition.");
    }

    // Reject if the party joined a different coalition between the invite and the accept.
    // The original invite guard only checks at send time; without re-checking here, accepting
    // overwrites coalitionId and leaves the party as a stale member of the prior coalition.
    if (party.coalitionId && !party.coalitionId.equals(coalition._id)) {
      throw badRequest("Your party is already a member of another coalition.");
    }

    // Check if party is already a member (should not happen, but prevents duplicates)
    const isAlreadyMember = coalition.members.some((m) => m.partyId.equals(party._id));
    if (isAlreadyMember) {
      // Remove from pendingInvites and return success
      await coalitionsCollection(db).updateOne(
        { _id: coalition._id },
        {
          $pull: { pendingInvites: { partyId: party._id } },
          $set: { updatedAt: new Date() },
        }
      );
      return NextResponse.json({ success: true, message: `Already a member of ${coalition.name}` });
    }

    const now = new Date();

    if (!(await admitPartyToCoalition(db, coalition, party, "pendingInvites", now))) {
      return errorResponse(
        409,
        "This request was already handled or the party joined another coalition."
      );
    }

    // Notify coalition chair
    const chairChar = coalition.chairCharacterId
      ? await charactersCollection(db).findOne(
          { _id: coalition.chairCharacterId },
          { projection: { userId: 1 } }
        )
      : null;
    if (chairChar) {
      await createNotification({
        userId: chairChar.userId,
        type: "coalition_invite_accepted",
        title: `Invite Accepted: ${party.name}`,
        message: `${party.name} has accepted your invitation to join "${coalition.name}".`,
        metadata: {
          coalitionId: coalition._id,
          coalitionSequentialId: coalition.sequentialId,
          coalitionName: coalition.name,
          partyId: party._id,
          partyName: party.name,
          countryId,
        },
      });
    }

    try {
      const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
      if (chairChar && coalition.chairCharacterId) {
        await awardAchievement(chairChar.userId, "coalition_builder", coalition.chairCharacterId);
      }
      const joiningChairId = party.chairId ?? character._id;
      const joiningUserId = await resolveUserIdFromCharacter(joiningChairId);
      if (joiningUserId) {
        await awardAchievement(joiningUserId, "coalition_builder", joiningChairId);
      }
    } catch {
      // Best-effort achievement hook.
    }

    return NextResponse.json({ success: true, message: `Joined ${coalition.name}` });
  } catch (error) {
    return handleRouteError(error);
  }
}
