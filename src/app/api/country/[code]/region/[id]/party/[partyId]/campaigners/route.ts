import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { findPartyBySequentialId, getStatePartyOrgDocumentId } from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGameTime } from "@/lib/time/gameTime";
import {
  getPartyTenure,
  STATE_LEADERSHIP_RELOCATION_DELAY_TURNS,
} from "@/lib/parties/leadershipTenure";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import type { Document } from "mongodb";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

const stateCampaignerSchema = z.object({
  // null / empty string clears the slot.
  campaignerId: z.string().min(1).nullable(),
});

/**
 * POST /api/country/[code]/region/[id]/party/[partyId]/campaigners —
 * chair-only set the state-party's campaigner (single slot, or null to
 * clear).
 *
 * Picker filter (enforced server-side): the character must be a member
 * of this party AND have `homeState === stateId` — campaigners must be
 * in-state per the chair's spec.
 *
 * Vice-chair cannot reassign; chair (state OR national) / admin only.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id: stateId, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const parsed = await parseJsonBody(request, stateCampaignerSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const statePartyKey = getStatePartyOrgDocumentId(stateId, party);
    const stateParty = await statePartyOrgCollection(db).findOne({ _id: statePartyKey });
    if (!stateParty) {
      return errorResponse(404, "Party has no presence in this state");
    }

    // Chair-only auth: state chair OR national chair OR admin.
    const isAdmin = authUser.isAdmin;
    const isStateChair = stateParty.chairId?.equals(authUser.character._id);
    const isNationalChair = party.chairId?.equals(authUser.character._id);
    if (!isAdmin && !isStateChair && !isNationalChair) {
      return errorResponse(
        403,
        "Only the state chair, national chair, or an admin can assign the state campaigner"
      );
    }

    let campaignerObjectId: ObjectId | null = null;
    if (parsed.data.campaignerId) {
      try {
        campaignerObjectId = new ObjectId(parsed.data.campaignerId);
      } catch {
        return errorResponse(400, "Malformed campaigner id");
      }

      const character = await charactersCollection(db).findOne(
        { _id: campaignerObjectId },
        { projection: { party: 1, countryId: 1, name: 1, homeState: 1, lastRelocatedTurn: 1 } }
      );
      if (!character) {
        return errorResponse(400, "Character not found");
      }
      if (character.party !== String(party.sequentialId) || character.countryId !== countryId) {
        return errorResponse(400, `${character.name} is not a current member of this party`);
      }
      if (character.homeState !== stateId) {
        return errorResponse(
          400,
          `${character.name} is not based in ${state.name} — state campaigners must be in-state`
        );
      }

      // Relocation-residency gate, mirroring the state-leadership appointment
      // rule (#949). Without it the leadership fix was trivially bypassed:
      // move a character into a fresh state and appoint them state campaigner
      // the same turn, which grants the same state-level campaign powers
      // (ticket #974). Admins keep the Admin Panel escape hatch.
      if (!isAdmin) {
        const { currentTurn } = await getGameTime();
        const relocTenure = getPartyTenure(
          character.lastRelocatedTurn,
          currentTurn,
          STATE_LEADERSHIP_RELOCATION_DELAY_TURNS
        );
        if (!relocTenure.eligible) {
          return errorResponse(
            403,
            `${character.name} relocated recently and can't be made state campaigner for ${relocTenure.turnsRemaining} more turn${relocTenure.turnsRemaining === 1 ? "" : "s"}.`,
            { extra: { turnsRemaining: relocTenure.turnsRemaining } }
          );
        }
      }
    }

    const now = new Date();
    await statePartyOrgCollection(db).updateOne(
      { _id: statePartyKey },
      { $set: { campaignerId: campaignerObjectId, updatedAt: now } }
    );

    await adminLogsCollection<Document>(db).insertOne({
      category: "system",
      action: "state_campaigner_changed",
      username: authUser.username,
      characterName: authUser.character.name,
      adminUsername: isAdmin ? authUser.username : undefined,
      details: campaignerObjectId
        ? `State campaigner for ${state.name} ${party.name} set.`
        : `State campaigner for ${state.name} ${party.name} cleared.`,
      createdAt: now,
    });

    return NextResponse.json({
      ok: true,
      message: campaignerObjectId ? "Campaigner assigned" : "Campaigner cleared",
      campaignerId: campaignerObjectId?.toString() ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
