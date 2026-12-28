/**
 * POST /api/unions/[id]/endorse-candidate — union leadership formally endorses
 * an active election candidate in their country.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { endorseElectionCandidate } from "@/lib/unions/commands/endorseCandidate";

const endorseCandidateSchema = z.object({
  electionId: z.string().length(24),
  candidateId: z.string().length(24),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/unions/[id]/endorse-candidate:${auth.user.userId}`,
      12,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, endorseCandidateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { id } = await params;
    const db = await getDb();
    const character = await getCharacterByUserId(db, auth.user.userId);
    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const result = await endorseElectionCandidate(db, character, id, parsed.data);
    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return handleRouteError(error);
  }
}
