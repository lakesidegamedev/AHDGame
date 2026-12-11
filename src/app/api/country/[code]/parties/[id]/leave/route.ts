import { logger } from "@/lib/observability/logger";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import {
  withdrawFromMismatchedPrimaries,
  cleanupPartyPositionsOnSwitch,
} from "@/lib/utils/electionCandidacy";
import { updatePartyPresence } from "@/lib/turn/partyOrg/presence";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import type { PoliticalParty } from "@/lib/db/types/party";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isSameCountry } from "@/lib/api/sameCountry";
import { emitPartyMembershipEvent, buildPartyEventSnapshots } from "@/lib/parties/membershipEvents";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";

// POST /api/country/[code]/parties/[id]/leave — Leave a political party and become independent
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 404, 429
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
      `api/country/[code]/parties/[id]/leave:${authResult.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const auth = authResult.user;

    const db = await getDb();
    return await withPartyTerritoryMutation(
      db,
      [{ countryId, partyId: id }],
      async () => {
        // Check if party exists
        const party = await findPartyBySequentialId(db, id, countryId);

        if (!party) {
          return errorResponse(404, "Party not found");
        }

        // Check if actually in this party - must match both party AND country
        if (auth.character.party !== id || !isSameCountry(auth.character, party)) {
          return errorResponse(400, "You are not a member of this party");
        }

        const now = new Date();
        const characterId = auth.character._id;

        // Becoming independent is NOT a party switch: leave lastPartySwitchAt
        // untouched so a recent join's cooldown still applies, but clear
        // partyJoinedAt since the third cooldown anchor no longer applies.
        await charactersCollection(db).updateOne(
          { _id: characterId },
          {
            $set: {
              party: "independent",
              partyInfluence: 0,
              updatedAt: now,
            },
            // foundedPartyId goes with the tenure anchors: a founder who walks out
            // must not keep the leadership exemption for a rejoin (leadershipTenure.ts).
            $unset: { partyJoinedAt: "", partyJoinedTurn: "", foundedPartyId: "" },
          }
        );

        // Update any ElectedOfficial records for this character to reflect the new party
        // This ensures Congress/Parliament and state legislature displays show the correct party
        await electedOfficialsCollection<Document>(db).updateMany(
          { characterId },
          { $set: { party: "independent", updatedAt: now } }
        );

        // Withdraw from any primaries where the character was registered under their old party
        const { withdrawnCount } = await withdrawFromMismatchedPrimaries(
          characterId,
          "independent"
        );
        if (withdrawnCount > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} withdrew from ${withdrawnCount} primary(ies) due to party switch`,
            { characterId: auth.character._id, withdrawnCount }
          );
        }

        // Clean up party positions and candidacies (state party positions and election candidacies)
        // Note: National party leadership is handled separately below for proper user feedback
        const cleanup = await cleanupPartyPositionsOnSwitch(
          characterId,
          id,
          "independent",
          countryId
        );
        if (cleanup.clearedStateLeadership.length > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} vacated state party positions: ${cleanup.clearedStateLeadership.join("; ")}`,
            { characterId: auth.character._id, positions: cleanup.clearedStateLeadership }
          );
        }
        if (cleanup.withdrawnStateElections > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} withdrew from ${cleanup.withdrawnStateElections} state party election(s)`,
            { characterId: auth.character._id, count: cleanup.withdrawnStateElections }
          );
        }
        if (cleanup.withdrawnNationalElections > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} withdrew from ${cleanup.withdrawnNationalElections} national party election(s)`,
            { characterId: auth.character._id, count: cleanup.withdrawnNationalElections }
          );
        }
        if (cleanup.removedFromCommittee) {
          logger.info("Party Leave", `${auth.character.name} removed from national committee`, {
            characterId: auth.character._id,
          });
        }
        if (cleanup.withdrawnCommitteeElections > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} withdrew from ${cleanup.withdrawnCommitteeElections} national committee election(s)`,
            { characterId: auth.character._id, count: cleanup.withdrawnCommitteeElections }
          );
        }
        if (cleanup.withdrawnEndorsements > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} withdrew ${cleanup.withdrawnEndorsements} player endorsement(s) due to party switch`,
            { characterId: auth.character._id, count: cleanup.withdrawnEndorsements }
          );
        }

        // Caucuses are scoped to a single (countryId, partyId), so leaving the
        // party means leaving the caucus. Closes membership, clears factionId,
        // withdraws chair candidacies, vacates chair/vice-chair seats, and frees
        // the character to found or join caucuses elsewhere.
        const caucusCleanup = await cleanupCaucusParticipationForCharacters(db, [characterId], {
          removeMembership: true,
          membershipStatus: "left",
          now,
        });
        if (caucusCleanup.membershipsClosed > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} left ${caucusCleanup.membershipsClosed} caucus(es)`,
            { characterId: auth.character._id, count: caucusCleanup.membershipsClosed }
          );
        }
        if (caucusCleanup.chairSeatsCleared > 0 || caucusCleanup.viceChairSeatsCleared > 0) {
          logger.info(
            "Party Leave",
            `${auth.character.name} vacated caucus leadership: ${caucusCleanup.chairSeatsCleared} chair, ${caucusCleanup.viceChairSeatsCleared} vice-chair`,
            {
              characterId: auth.character._id,
              chairSeatsCleared: caucusCleanup.chairSeatsCleared,
              viceChairSeatsCleared: caucusCleanup.viceChairSeatsCleared,
            }
          );
        }

        // Build party update
        const partyUpdate: Record<string, unknown> = {
          updatedAt: now,
        };

        // Check if leaving member holds any leadership position
        const isChair = party.chairId?.toString() === characterId.toString();
        const isViceChair = party.viceChairId?.toString() === characterId.toString();
        const isTreasurer = party.treasurerId?.toString() === characterId.toString();

        if (isChair) {
          partyUpdate.chairId = null;
        }
        if (isViceChair) {
          partyUpdate.viceChairId = null;
        }
        if (isTreasurer) {
          partyUpdate.treasurerId = null;
        }

        // Update party: decrement member count and clear leadership if needed
        await politicalPartiesCollection(db).updateOne(
          { _id: party._id },
          {
            $inc: { memberCount: -1 },
            $set: partyUpdate,
          }
        );

        // If the chair left, clear coalitionChairCharacterId for any coalition this party leads
        if (isChair) {
          await coalitionsCollection<Document>(db).updateMany(
            { chairPartyId: party._id },
            { $set: { chairCharacterId: null, updatedAt: now } }
          );
        }

        // Clear any state-level party leadership seats this character held. Leaving the
        // party invalidates a state chair/vice chair/treasurer seat; a stale id would
        // permanently block new appointments ("not vacant").
        await statePartyOrgCollection<Document>(db).updateMany(
          { chairId: characterId },
          { $set: { chairId: null, updatedAt: now } }
        );
        await statePartyOrgCollection<Document>(db).updateMany(
          { viceChairId: characterId },
          { $set: { viceChairId: null, updatedAt: now } }
        );
        await statePartyOrgCollection<Document>(db).updateMany(
          { treasurerId: characterId },
          { $set: { treasurerId: null, updatedAt: now } }
        );
        await statePartyOrgCollection<Document>(db).updateMany(
          { campaignerId: characterId },
          { $set: { campaignerId: null, updatedAt: now } }
        );

        // Update presence for the party the character left
        await updatePartyPresence(db, auth.character.homeState, id);

        await emitPartyMembershipEvent({
          db,
          countryId,
          character: auth.character,
          oldPartyId: id,
          newPartyId: "independent",
          reason: "leave",
          actor: auth.character,
          actorRole: "self",
          now,
          metadata: {
            vacatedChair: isChair,
            vacatedViceChair: isViceChair,
            vacatedTreasurer: isTreasurer,
            removedFromCommittee: cleanup.removedFromCommittee,
          },
          snapshots: buildPartyEventSnapshots({
            character: auth.character,
            oldParty: party,
            newParty: null,
            newIsIndependent: true,
          }),
        });

        let message = `You have left the ${party.name}`;
        const vacatedPositions: string[] = [];
        if (isChair) {
          vacatedPositions.push(getPartyRoleLabel(countryId, "chair"));
        }
        if (isViceChair) {
          vacatedPositions.push(getPartyRoleLabel(countryId, "viceChair"));
        }
        if (isTreasurer) {
          vacatedPositions.push(getPartyRoleLabel(countryId, "treasurer"));
        }
        if (cleanup.removedFromCommittee) {
          vacatedPositions.push(getPartyRoleLabel(countryId, "committee"));
        }
        if (vacatedPositions.length > 0) {
          message += ` and vacated the ${vacatedPositions.join(", ")} position${vacatedPositions.length > 1 ? "s" : ""}`;
        }

        return NextResponse.json({
          success: true,
          message,
          vacatedPosition: isChair
            ? "chair"
            : isViceChair
              ? "viceChair"
              : isTreasurer
                ? "treasurer"
                : null,
          removedFromCommittee: cleanup.removedFromCommittee,
        });
      },
      auth.character
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
