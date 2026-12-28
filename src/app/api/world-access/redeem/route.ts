import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { redeemWorldAccessCode } from "@/lib/auth/worldAccess";
import { setWorldAccessGateCookie } from "@/lib/auth/worldAccessGateCookie";
import { getDb } from "@/lib/mongodb";

const redeemSchema = z.object({
  code: z.string().min(1).max(64),
});

/** POST /api/world-access/redeem: redeem an access or invite code for the signed-in user. */
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const limit = checkRateLimit(`world-access-redeem:${auth.user.userId}`, 15, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, redeemSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const result = await redeemWorldAccessCode(db, {
      userId: auth.user.userId,
      username: auth.user.username,
      rawCode: parsed.data.code,
    });

    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }

    const cookieStore = await cookies();
    await setWorldAccessGateCookie(cookieStore, false);

    return NextResponse.json(
      {
        ok: true,
        granted: true,
        alreadyGranted: result.alreadyGranted,
        codeUsed: result.codeUsed ?? null,
        invitedBy: result.invitedBy ?? null,
        inviteCodes: result.inviteCodes,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
