import { logger } from "@/lib/observability/logger";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { statePartyAppointmentSchema } from "@/lib/api/schemas/leadership";
import { createAdminLog } from "@/lib/adminLog";
import type { Character } from "@/lib/db/types/character";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import {
  findPartyBySequentialId,
  getPartyIdString,
  getStatePartyOrgDocumentId,
} from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getGameTime } from "@/lib/time/gameTime";
import {
  getPartyTenure,
  STATE_LEADERSHIP_RELOCATION_DELAY_TURNS,
} from "@/lib/parties/leadershipTenure";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { usersCollection } from "@/lib/db/repositories/users";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

type LeadershipPosition = "chair" | "viceChair" | "treasurer";

// POST /api/country/[code]/region/[id]/party/[partyId]/leadership — Appoint a character to a state party leadership position
// Auth: requireAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = id;

    // Verify authentication
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/region/[id]/party/[partyId]/leadership:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const authUser = auth.user;

    const db = await getDb();

    // Verify state exists
    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    // Verify party exists
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const parsed = await parseJsonBody(request, statePartyAppointmentSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { position, characterId } = parsed.data;

    const partyKey = getPartyIdString(party);

    // Get or create state party org record
    const statePartyOrgId = getStatePartyOrgDocumentId(stateId, party);
    const statePartyOrg = await statePartyOrgCollection(db).findOne({
      _id: statePartyOrgId,
    });

    // Check authorization
    const isAdmin = authUser.isAdmin;
    const userCharacterId = authUser.character?._id.toString();
    const nationalChairId = party.chairId?.toString();

    const isNationalChair = nationalChairId && userCharacterId === nationalChairId;

    // Vice chair and treasurer are elected positions — only admins can directly appoint them
    if (position !== "chair" && !isAdmin) {
      return errorResponse(403, "Vice chair and treasurer positions are filled by election");
    }

    // National chair can appoint state chair, but ONLY when vacant
    if (!isAdmin) {
      if (!isNationalChair) {
        return errorResponse(
          403,
          "Unauthorized - You must be the national party chair or an admin"
        );
      }
      // Verify the existing chair is still valid — a stale chairId pointing
      // to a deleted/banned/party-left character does not block appointment.
      let chairPositionIsVacant = true;
      if (statePartyOrg?.chairId) {
        const existingChair = await charactersCollection(db).findOne(
          {
            _id: statePartyOrg.chairId,
          },
          { projection: { party: 1 } }
        );
        if (existingChair && existingChair.party === partyKey) {
          chairPositionIsVacant = false;
        }
      }
      if (!chairPositionIsVacant) {
        return errorResponse(
          403,
          "State chair position is not vacant - national chair cannot remove or replace an elected state chair"
        );
      }
      if (!characterId) {
        return errorResponse(403, "National party chair cannot vacate the state chair position");
      }
    }

    // If appointing a character
    let appointedCharacter: Character | null = null;
    if (characterId) {
      let characterObjectId: ObjectId;
      try {
        characterObjectId = new ObjectId(characterId);
      } catch {
        return errorResponse(400, "Invalid characterId format");
      }

      // Find the character
      appointedCharacter = await charactersCollection(db).findOne(
        {
          _id: characterObjectId,
        },
        { projection: { _id: 1, name: 1, party: 1, homeState: 1, userId: 1, lastRelocatedTurn: 1 } }
      );

      if (!appointedCharacter) {
        return errorResponse(404, "Character not found");
      }

      // Validate character is in this party
      if (appointedCharacter.party !== partyKey) {
        return errorResponse(400, "Character must be a member of this party");
      }

      // Validate character is in this state
      if (appointedCharacter.homeState !== stateId) {
        return errorResponse(400, "Character must be from this state");
      }

      // Check if character is banned
      const user = await usersCollection(db).findOne({ _id: appointedCharacter.userId });
      if (user?.isBanned) {
        return errorResponse(400, "Cannot appoint a banned user");
      }

      // Relocation-tenure gate: a character who relocated within the last
      // STATE_LEADERSHIP_RELOCATION_DELAY_TURNS turns can't be appointed into
      // state leadership. Applies on EVERY path through this route — including
      // when an admin is also the national chair — so the only exemption is the
      // dedicated Admin Panel route (/api/admin/state-party/.../appoint).
      const { currentTurn } = await getGameTime();
      const relocTenure = getPartyTenure(
        appointedCharacter.lastRelocatedTurn,
        currentTurn,
        STATE_LEADERSHIP_RELOCATION_DELAY_TURNS
      );
      if (!relocTenure.eligible) {
        return errorResponse(
          403,
          `${appointedCharacter.name} relocated recently and can't be appointed to state leadership for ${relocTenure.turnsRemaining} more turn${relocTenure.turnsRemaining === 1 ? "" : "s"}.`,
          { extra: { turnsRemaining: relocTenure.turnsRemaining } }
        );
      }
    }

    // Build the update
    const now = new Date();
    const positionField = `${position}Id`;
    const updateValue = characterId ? new ObjectId(characterId) : null;
    const leadershipReset: Partial<Pick<StatePartyOrg, "chairId" | "viceChairId" | "treasurerId">> =
      {};
    if (statePartyOrg && updateValue) {
      const otherPositions: LeadershipPosition[] = ["chair", "viceChair", "treasurer"].filter(
        (p) => p !== position
      ) as LeadershipPosition[];
      for (const otherPos of otherPositions) {
        const otherField = `${otherPos}Id` as keyof Pick<
          StatePartyOrg,
          "chairId" | "viceChairId" | "treasurerId"
        >;
        const otherId = statePartyOrg[otherField];
        if (otherId?.equals(updateValue)) {
          leadershipReset[otherField] = null;
        }
      }
    }

    // Build $setOnInsert without the field being updated (to avoid conflict).
    // countryId is REQUIRED: a row created here without it is invisible to
    // every countryId-scoped query (e.g. build-org PS spend, which then fails
    // with "missing-row"), and to the state overview party list.
    const setOnInsertFields: Record<string, unknown> = {
      countryId,
      stateId,
      partyId: partyKey,
      organization: 0,
      createdAt: now,
    };

    // Add the other leadership fields (not the one being set). A field that is
    // already cleared via leadershipReset lives in $set, so it must NOT also
    // appear in $setOnInsert — MongoDB rejects the same path in both operators
    // with "Updating the path 'viceChairId' would create a conflict" (the doc
    // mutates both when the appointee currently holds another position).
    if (position !== "chair" && !("chairId" in leadershipReset)) setOnInsertFields.chairId = null;
    if (position !== "viceChair" && !("viceChairId" in leadershipReset))
      setOnInsertFields.viceChairId = null;
    if (position !== "treasurer" && !("treasurerId" in leadershipReset))
      setOnInsertFields.treasurerId = null;

    await statePartyOrgCollection(db).updateOne(
      { _id: statePartyOrgId },
      {
        $set: {
          ...leadershipReset,
          [positionField]: updateValue,
          updatedAt: now,
        },
        $setOnInsert: setOnInsertFields,
      },
      { upsert: true }
    );

    // Log the action
    const positionLabel =
      position === "chair" ? "Chair" : position === "viceChair" ? "Vice Chair" : "Treasurer";

    if (appointedCharacter) {
      const appointedUser = await usersCollection(db).findOne({ _id: appointedCharacter.userId });
      await createAdminLog({
        category: "election",
        action: "official_appointed",
        username: appointedUser?.username || "unknown",
        characterName: appointedCharacter.name,
        adminUsername: authUser.username,
        details: `Appointed as ${state.name} ${party.name} State ${positionLabel}`,
      });
      try {
        const { awardAchievement } = await import("@/lib/achievements");
        await awardAchievement(appointedCharacter.userId, "party_leader", appointedCharacter._id);
      } catch (e) {
        logger.error("party/leadership", "Achievement check failed", e);
      }
    } else {
      // Vacating the position
      await createAdminLog({
        category: "system",
        action: "party_org_updated",
        username: authUser.username,
        details: `Vacated ${state.name} ${party.name} State ${positionLabel} position`,
      });
    }

    return NextResponse.json({
      success: true,
      message: characterId
        ? `${appointedCharacter!.name} appointed as ${state.name} ${party.name} State ${positionLabel}`
        : `${state.name} ${party.name} State ${positionLabel} position vacated`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
