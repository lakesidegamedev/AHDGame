import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { claimCreatorSeat } from "@/lib/creatorSeats/creatorSeat";
import { getDb } from "@/lib/mongodb";

const claimSchema = z.object({
  code: z.string().min(1).max(64),
  nppId: z.string().length(24),
  officeType: z.string().min(1).max(64),
});

/** POST /api/world-access/creator-seat: take over an NPP seat with a creator code. */
export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const limit = checkRateLimit(`creator-seat:${auth.user.userId}`, 15, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, claimSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const result = await claimCreatorSeat(await getDb(), {
      rawCode: parsed.data.code,
      userId: auth.user.userId,
      characterId: String(auth.user.character._id),
      nppId: parsed.data.nppId,
      officeType: parsed.data.officeType,
    });
    if (!result.ok) return errorResponse(result.status, result.error);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
