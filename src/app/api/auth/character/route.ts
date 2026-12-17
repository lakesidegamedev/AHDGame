import { loadCampaignActionPrices } from "@/lib/actions/campaignActionPrices";
import { withNoStore } from "@/lib/api/withNoStore";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { createCharacterSchema } from "@/lib/api/schemas/settings";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { createCharacterForAccount } from "@/lib/auth/characterCreation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";
import { ACCOUNT_CHANGED_MESSAGE } from "@/lib/auth/rules/providerLinkSession";
import { recordAudit } from "@/lib/audit/recordAudit";

// POST /api/auth/character — Creates a new character for the authenticated user with starting stats and referral bonuses.
// Auth: requireBasicAuth
// Errors: 400, 401, 409, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const userId = auth.user.userId;

    const rateLimit = checkRateLimit(`api/auth/character:${userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, createCharacterSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    if (parsed.data.expectedUserId && parsed.data.expectedUserId !== userId) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.character_create.account_mismatch",
        actor: { kind: "player", userId: new ObjectId(userId) },
        subject: { type: "account", id: userId },
        outcome: "rejected",
        reason: "account_mismatch",
      });
      return errorResponse(409, ACCOUNT_CHANGED_MESSAGE, { code: "ACCOUNT_CHANGED" });
    }
    return await createCharacterForAccount(userId, parsed.data);
  } catch (error) {
    return handleRouteError(error);
  }
}

// GET /api/auth/character — Returns the current user's character document.
// `?include=homeState` adds the GDP and population the action cost quotes need,
// so /actions can price its cards from its first character request instead of
// following it with a state round trip.
// Auth: requireBasicAuth
// Errors: 401, 404
// GET endpoint to fetch current user's character
async function handleGET(request?: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const userId = auth.user.userId;

    const db = await getDb();
    // Scope by activeCharacterId when present so multi-character accounts resolve the
    // same character /api/auth/me uses. Without this, downstream pages (actions,
    // settings, etc.) silently operate on whichever character was inserted first.
    const userDoc = await usersCollection<Document>(db).findOne(
      { _id: new ObjectId(userId) },
      { projection: { activeCharacterId: 1 } }
    );
    const characterQuery = userDoc?.activeCharacterId
      ? { _id: userDoc.activeCharacterId, userId: new ObjectId(userId) }
      : { userId: new ObjectId(userId) };
    // full-read(characters): The response exposes the complete current character document.
    const character = await charactersCollection(db).findOne(characterQuery);

    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const include = request
      ? (new URL(request.url).searchParams.get("include")?.split(",") ?? [])
      : [];
    const includeHomeState = include.includes("homeState") && !!character.homeState;
    const includeActionPrices = include.includes("actionPrices");
    if (!includeHomeState && !includeActionPrices) return NextResponse.json(character);

    const [state, actionPrices] = await Promise.all([
      includeHomeState
        ? statesCollection(db).findOne(
            { _id: character.homeState, countryId: character.countryId },
            { projection: { gdp: 1, population: 1 } }
          )
        : null,
      includeActionPrices ? loadCampaignActionPrices(db, character) : null,
    ]);

    return NextResponse.json({
      ...character,
      ...(includeHomeState && {
        homeStateEconomics:
          state && typeof state.gdp === "number" && typeof state.population === "number"
            ? { gdp: state.gdp, population: state.population }
            : null,
      }),
      ...(includeActionPrices && { actionPrices }),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
