import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { discordRoleCharacterSchema } from "@/lib/api/schemas/settings";
import {
  selectDiscordRoleCharacter,
  sortCharactersByCreation,
} from "@/lib/api/commands/discord-bot/sync-roles/selectRoleCharacter";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" };

// GET /api/settings/discord-role-character — Lists the signed-in user's active profiles
// and which one currently drives Discord auto-role sync (defaults to the first/oldest profile).
export async function GET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/settings/discord-role-character:${auth.user.userId}`,
      60,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const [user, rawCharacters] = await Promise.all([
      usersCollection(db).findOne({ _id: userId }, { projection: { discordRoleCharacterId: 1 } }),
      charactersCollection(db)
        .find({ userId }, { projection: { _id: 1, name: 1, countryId: 1, createdAt: 1 } })
        .toArray(),
    ]);
    if (!user) {
      return errorResponse(404, "User not found");
    }

    const ordered = sortCharactersByCreation(rawCharacters);
    const selected = selectDiscordRoleCharacter(ordered, user.discordRoleCharacterId);
    const preferredId =
      user.discordRoleCharacterId && ordered.some((c) => c._id.equals(user.discordRoleCharacterId!))
        ? user.discordRoleCharacterId.toString()
        : null;

    return NextResponse.json(
      {
        discordRoleCharacterId: preferredId,
        selectedCharacterId: selected ? selected._id.toString() : null,
        characters: ordered.map((c, index) => ({
          id: c._id.toString(),
          name: c.name,
          countryId: c.countryId ?? "US",
          isFirst: index === 0,
        })),
      },
      { headers: PRIVATE_NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

// PATCH /api/settings/discord-role-character — Sets which active profile drives Discord
// auto-role sync, or clears the preference (null) to default back to the first profile.
export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/settings/discord-role-character-write:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, discordRoleCharacterSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const { characterId } = parsed.data;

    if (characterId === null) {
      await usersCollection(db).updateOne(
        { _id: userId },
        { $unset: { discordRoleCharacterId: "" }, $set: { updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, discordRoleCharacterId: null });
    }

    if (!isHexObjectIdString(characterId)) {
      return errorResponse(400, "Invalid characterId");
    }

    const targetId = new ObjectId(characterId);
    const owned = await charactersCollection(db).findOne(
      { _id: targetId, userId },
      { projection: { _id: 1 } }
    );
    if (!owned) {
      return errorResponse(404, "Character not found");
    }

    await usersCollection(db).updateOne(
      { _id: userId },
      { $set: { discordRoleCharacterId: targetId, updatedAt: new Date() } }
    );

    return NextResponse.json({ ok: true, discordRoleCharacterId: targetId.toString() });
  } catch (error) {
    return handleRouteError(error);
  }
}
