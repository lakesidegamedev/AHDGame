import { flushServerPosthog } from "@/lib/analytics/serverPosthog";
// POST — Retires the active character
// Auth: requireAuthWithCharacter
// Errors: 401 (unauthenticated or no character)

import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { invalidateCachedUser } from "@/lib/auth/userDocCache";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { handleRouteError } from "@/lib/api/errors";
import { retireCharacter } from "@/lib/retireCharacter";
import { buildRetireRecapOpts } from "@/lib/recap/retireRecapOpts";
import { needsCharacterHint } from "@/lib/auth/characterGate";
import { setCharacterGateCookie } from "@/lib/auth/characterGateCookie";
import { ObjectId } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";

export async function POST(request: Request) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/auth/retire-character:${auth.user.userId}`, 5, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);

    // Build the Wrapped recap while actionLogs are still intact (no-op when the
    // gate is off); retireCharacter stamps it onto the archived doc.
    const recapOpts = await buildRetireRecapOpts(db, auth.user.character);
    await retireCharacter(db, auth.user.character, userId, "player_deleted", recapOpts);
    invalidateCachedUser(auth.user.userId);

    const remaining = await charactersCollection(db).findOne(
      { userId },
      { projection: { _id: 1 } }
    );

    // Gate into /create-character only when no active character remains on the
    // account (admins/moderators are exempt via needsCharacterHint).
    await setCharacterGateCookie(
      await cookies(),
      needsCharacterHint({
        role: auth.user.role,
        isAdmin: auth.user.isAdmin === true,
        hasCharacter: remaining !== null,
      })
    );

    await flushServerPosthog();
    return NextResponse.json({ success: true, hasRemainingCharacter: remaining !== null });
  } catch (error) {
    return handleRouteError(error);
  }
}
