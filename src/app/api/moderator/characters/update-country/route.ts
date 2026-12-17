import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireModerator } from "@/lib/api/requireModerator";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createModAuditLog } from "@/lib/modAuditLog";
import { performRelocation } from "@/lib/character/performRelocation";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isCountryEnabledForPlayers } from "@/lib/countryAccess";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";

const updateCountrySchema = z.object({
  username: z.string().min(1, "Username is required"),
  // Runtime-validated below via isCountryEnabledForPlayers so admin-enabled
  // countries are accepted without a code redeploy.
  countryId: z.string(),
  homeState: z.string().optional(),
});

// PATCH /api/moderator/characters/update-country — Change countryId/homeState via the full relocation pipeline.
// Auth: requireModerator
// Errors: 400, 403, 404
export async function PATCH(request: Request) {
  try {
    const auth = await requireModerator();
    if (!auth.ok) return auth.response;
    const { user: moderator } = auth;

    const parsed = await parseJsonBody(request, updateCountrySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { username, countryId: rawCountryId, homeState } = parsed.data;
    const countryId = rawCountryId.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, `Unknown country: ${rawCountryId}`);
    }

    const db = await getDb();
    if (!(await isCountryEnabledForPlayers(db, countryId))) {
      return errorResponse(400, `Country ${countryId} is not enabled for players`);
    }

    const user = await usersCollection<Document>(db).findOne({ username });
    if (!user) {
      return errorResponse(404, `User '${username}' not found`);
    }
    if (user.role === "admin") {
      return errorResponse(403, "Cannot perform actions on admin accounts");
    }

    const character = await charactersCollection(db).findOne(
      { userId: user._id },
      {
        projection: {
          _id: 1,
          name: 1,
          homeState: 1,
          countryId: 1,
          currentOffice: 1,
          party: 1,
          partyJoinedAt: 1,
          lastPartySwitchAt: 1,
          careerHistory: 1,
        },
      }
    );
    if (!character) {
      return errorResponse(404, `No character found for user '${username}'`);
    }

    const targetStateId = homeState ?? character.homeState;
    const targetState = await statesCollection(db).findOne(
      { _id: targetStateId, countryId },
      { projection: { _id: 1, countryId: 1 } }
    );
    if (!targetState) {
      return errorResponse(400, `No state "${targetStateId}" in country "${countryId}"`);
    }

    if (character.homeState === targetStateId && (character.countryId ?? "US") === countryId) {
      return NextResponse.json({
        success: true,
        message: "No changes made (character already in target location)",
        character: {
          name: character.name,
          countryId: character.countryId ?? "US",
          homeState: character.homeState,
        },
      });
    }

    const outcome = await performRelocation(db, character, targetState);

    await createModAuditLog({
      moderatorId: moderator.userId,
      moderatorName: moderator.username,
      action: "update_character_country",
      targetUserId: user._id.toString(),
      targetUsername: user.username,
      details: `Relocated ${character.name} to ${countryId} (${targetStateId}) via full pipeline`,
    });

    return NextResponse.json({
      success: true,
      message: `Relocated ${character.name} to ${countryId} (${targetStateId}).`,
      character: {
        name: character.name,
        oldCountryId: character.countryId ?? "US",
        oldHomeState: character.homeState,
        newCountryId: countryId,
        newHomeState: targetStateId,
      },
      outcome,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
