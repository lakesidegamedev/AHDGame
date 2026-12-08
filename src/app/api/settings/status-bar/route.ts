import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { statusBarLayoutSchema } from "@/lib/api/schemas/settings";
import type { User } from "@/lib/db/types/user";
import { usersCollection } from "@/lib/db/repositories/users";

// PATCH /api/settings/status-bar — Updates the authenticated user's status bar layout preference
// Auth: requireBasicAuth
// Errors: 400, 401, 429
export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/settings/status-bar:${auth.user.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, statusBarLayoutSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { layout } = parsed.data;

    const db = await getDb();
    await usersCollection(db).updateOne(
      { _id: new ObjectId(auth.user.userId) },
      { $set: { statusBarLayout: layout, updatedAt: new Date() } }
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
