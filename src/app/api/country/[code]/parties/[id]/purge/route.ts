import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { z } from "zod";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { canActAsChair } from "@/lib/parties/actingChair";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  canExpelMember,
  computeChairPurgeCosts,
  EXPULSION_REASON_MAX_LENGTH,
  resolvePartyPurgeEnabled,
} from "@/lib/parties/rules/memberExpulsion";
import { executePartyMemberExpulsion, revokePartyMemberBan } from "@/lib/parties/expelMember";

// POST /api/country/[code]/parties/[id]/purge — Chair expels a regular member from the party.
// DELETE /api/country/[code]/parties/[id]/purge — Chair lifts an expulsion ban for a character.
// Auth: requireAuthWithCharacter (chair or acting vice-chair)
// Errors: 400, 401, 403, 404, 429

const bodySchema = z.object({
  characterId: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid character ID"),
  reason: z.string().trim().max(EXPULSION_REASON_MAX_LENGTH).optional(),
});

const unbanBodySchema = z.object({
  characterId: schemas.objectId,
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    if (authResult.user.isBanned) {
      return errorResponse(403, "Account is banned");
    }
    const { character: chair, userId } = authResult.user;

    const rateLimit = checkRateLimit(`api/country/[code]/parties/[id]/purge:${userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const purgeGateState = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { partyPurgeEnabled: 1 } }
    );
    if (!resolvePartyPurgeEnabled(purgeGateState)) {
      return errorResponse(403, "Party purges are currently disabled.");
    }

    return await withPartyTerritoryMutation(db, [{ countryId, partyId }], async () => {
      const party = await findPartyBySequentialId(db, partyId, countryId);
      if (!party) {
        return errorResponse(404, "Party not found");
      }
      if (party.isDefunct) {
        return errorResponse(400, "This party has been dissolved");
      }

      if (!canActAsChair(party, chair._id)) {
        return errorResponse(
          403,
          "Only the party Chair (or acting Vice-Chair when the chair seat is vacant) can purge members"
        );
      }

      const targetId = new ObjectId(parsed.data.characterId);
      // Characters collection contains only player characters; NPPs live in 'npps'
      const target = await charactersCollection(db).findOne(
        { _id: targetId },
        {
          projection: {
            _id: 1,
            party: 1,
            countryId: 1,
            partyInfluence: 1,
            purgeRejoinBlocks: 1,
            homeState: 1,
            userId: 1,
            name: 1,
          },
        }
      );

      if (!target) {
        return errorResponse(404, "Character not found");
      }

      const eligibility = canExpelMember({
        partyId,
        partyCountryId: party.countryId ?? "US",
        chairId: party.chairId?.toString() ?? null,
        viceChairId: party.viceChairId?.toString() ?? null,
        treasurerId: party.treasurerId?.toString() ?? null,
        committeeIds: (party.committeeIds ?? []).map((id) => id.toString()),
        targetId: target._id.toString(),
        targetPartyId: target.party,
        targetCountryId: target.countryId,
        actorId: chair._id.toString(),
      });
      if (!eligibility.ok) {
        return errorResponse(400, eligibility.error);
      }

      const currentTurn = await getCurrentTurn(db);
      const costs = computeChairPurgeCosts({
        currentTurn,
        lastPurgeAtTurn: party.lastPurgeAtTurn,
        purgeCount: party.purgeCount,
        targetPartyInfluence: target.partyInfluence,
      });
      if (costs.cooldownActive) {
        return errorResponse(
          429,
          `Purge is on cooldown for ${costs.turnsRemaining} more turn${costs.turnsRemaining === 1 ? "" : "s"}`,
          { extra: { turnsRemaining: costs.turnsRemaining } }
        );
      }

      const now = new Date();

      // Run expulsion before charging the Chair so a failed eligibility check
      // never leaves the Chair debited while the member remains in the party.
      const expulsion = await executePartyMemberExpulsion({
        db,
        party,
        target,
        method: "purge",
        actor: chair,
        currentTurn,
        now,
        reason: parsed.data.reason,
        extraPartySet: {
          lastPurgeAtTurn: currentTurn,
          purgeCount: costs.nextPurgeCount,
        },
        extraEventMeta: {
          influenceCost: costs.influenceCost,
          infamyCost: costs.infamyCost,
        },
      });
      if (!expulsion.ok) {
        return errorResponse(400, expulsion.error);
      }

      // Apply infamy and party-influence cost to the Chair after expulsion succeeds.
      await charactersCollection(db).updateOne(
        { _id: chair._id },
        {
          $set: {
            infamy: Math.min(100, (chair.infamy ?? 0) + costs.infamyCost),
            partyInfluence: Math.max(0, (chair.partyInfluence ?? 0) - costs.influenceCost),
            updatedAt: now,
          },
        }
      );

      return NextResponse.json({
        success: true,
        message: `${target.name} has been expelled from ${party.name}.`,
        infamyCost: costs.infamyCost,
        purgeCount: costs.nextPurgeCount,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    if (authResult.user.isBanned) {
      return errorResponse(403, "Account is banned");
    }
    const { character: chair, userId } = authResult.user;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/purge:unban:${userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, unbanBodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const targetCharacterId = new ObjectId(parsed.data.characterId);
    const db = await getDb();

    return await withPartyTerritoryMutation(db, [{ countryId, partyId }], async () => {
      const party = await findPartyBySequentialId(db, partyId, countryId);
      if (!party) {
        return errorResponse(404, "Party not found");
      }
      if (party.isDefunct) {
        return errorResponse(400, "This party has been dissolved");
      }
      if (!canActAsChair(party, chair._id)) {
        return errorResponse(
          403,
          "Only the party Chair (or acting Vice-Chair when the chair seat is vacant) can lift expulsion bans"
        );
      }

      const currentTurn = await getCurrentTurn(db);
      const now = new Date();
      const result = await revokePartyMemberBan({
        db,
        party,
        targetCharacterId,
        method: "chair",
        actor: chair,
        currentTurn,
        now,
      });

      if (!result.removed) {
        return errorResponse(404, "That character is not currently banned from this party.");
      }

      return NextResponse.json({
        success: true,
        message: `Expulsion ban lifted for ${result.entry?.characterName ?? "member"}.`,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
