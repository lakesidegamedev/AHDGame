import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { setBankRates } from "@/lib/banking/rates";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const ratesSchema = z.object({
  // Optional because an investment charter sets only its lending offset; a
  // deposit-taking charter still needs both (validated in setBankRates).
  depositOffset: z.number().finite().optional(),
  lendingOffset: z.number().finite(),
});

// PUT /api/corporations/[id]/bank/rates — Set deposit and lending offsets (CEO only).
// Auth: requireAuth (CEO)
// Errors: 400, 401, 403, 404
export async function PUT(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/bank/rates:${auth.user.userId}`,
      10,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!(await isPrivateBankingEnabled())) {
      throw notFound("Not found");
    }

    const { id } = await params;
    const parsed = await parseJsonBody(request, ratesSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoAuth = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!ceoAuth.ok) return ceoAuth.response;

    const result = await setBankRates(
      db,
      corporation._id,
      parsed.data.depositOffset,
      parsed.data.lendingOffset
    );

    if (!result.ok) {
      return errorResponse(400, result.error);
    }

    return NextResponse.json({
      success: true,
      depositOffset: result.depositOffset,
      lendingOffset: result.lendingOffset,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
