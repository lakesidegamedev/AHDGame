import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { appointSubsidiaryCeo } from "@/lib/corporations/subsidiaries/commands/appointSubsidiaryCeo";
import { canActOnCorporationAsParent } from "@/lib/corporations/subsidiaries/authorization";
import { listSubsidiaryNppCandidates } from "@/lib/corporations/subsidiaries/nppCandidates";
import { corporationLane } from "@/lib/corporations/caretakerCeo";
import { effectiveSubsidiaryGovernanceGrade } from "@/lib/corporations/rules/subsidiaryGovernance";

const bodySchema = z.object({
  ceoType: z.enum(["character", "npp"]),
  characterId: schemas.objectId.optional(),
  forcedNppId: schemas.objectId.optional(),
  preserveDirection: z.boolean().optional(),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/corporations/[id]/subsidiary/appoint-ceo
 * Lists available free NPP executives in the subsidiary's country ranked by
 * lane level and operating record for parent CEO executive hiring and swaps.
 */
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const authorized = await canActOnCorporationAsParent(db, auth.user, corporation);
    if (!authorized) {
      return errorResponse(403, "Only the controlling parent CEO may browse executive candidates.");
    }

    const boardSeats = corporation.boardOfDirectors ?? [];
    const governanceGrade = effectiveSubsidiaryGovernanceGrade({
      storedRating: corporation.governanceRating,
      boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
      boardSeatTotal: boardSeats.length,
      boardReputation: corporation.boardReputation,
      boardScandals: corporation.boardScandals,
    });
    const candidates = await listSubsidiaryNppCandidates(
      db,
      corporation.countryId,
      corporationLane(corporation),
      24,
      governanceGrade
    );
    return NextResponse.json({ candidates, governanceGrade });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * POST /api/corporations/[id]/subsidiary/appoint-ceo
 * Parent CEO reseats the subsidiary's CEO (human character or NPP caretaker).
 * Auth: derived parent control. Feature-gated.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`subsidiary-appoint-ceo:${auth.user.userId}`, 10, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { id } = await params;
    const subResolved = await resolveCorporation(db, id);
    if (!subResolved.ok) return subResolved.response;

    const turn = await getCurrentTurn(db).catch(() => 0);
    const result = await appointSubsidiaryCeo(db, {
      sub: subResolved.corporation,
      callerUserId: new ObjectId(auth.user.userId),
      callerCharacterId: auth.user.activeCharacterId,
      ceoType: parsed.data.ceoType,
      characterId: parsed.data.characterId ? new ObjectId(parsed.data.characterId) : undefined,
      forcedNppId: parsed.data.forcedNppId,
      preserveDirection: parsed.data.preserveDirection,
      turn,
      now: new Date(),
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({
      success: true,
      ceoType: result.ceoType,
      nppId: result.nppId,
      nppName: result.nppName,
      level: result.level,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
