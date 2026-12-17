import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { corpOverviewModeSchema } from "@/lib/api/schemas/settings";
import type { User } from "@/lib/db/types/user";
import { usersCollection } from "@/lib/db/repositories/users";

// PATCH /api/settings/corp-overview-mode — Updates the authenticated user's corporation overview layout (simple or pro)
// Auth: requireBasicAuth
// Errors: 400, 401, 429
export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const user = auth.user;

    const rateLimit = checkRateLimit(`api/settings/corp-overview-mode:${user.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, corpOverviewModeSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { corpOverviewMode } = parsed.data;

    const db = await getDb();

    await usersCollection(db).updateOne(
      { _id: new ObjectId(user.userId) },
      { $set: { corpOverviewMode } }
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
