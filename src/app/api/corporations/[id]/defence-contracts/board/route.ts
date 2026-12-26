// POST /api/corporations/[id]/defence-contracts/board — sign a posted DOD requirement
//
// Auth: the corporation's CEO (or admin). Signing is the supplier's acceptance, so there is
// no second confirmation step: the offer leaves the board and the order starts delivering.
//
// Errors: 400, 401, 403, 404, 409
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { signBoardOffer } from "@/lib/military/procurementBoard/sign";
import { getCachedGameStateCore } from "@/lib/gameState";
import { resolveGameYear } from "@/lib/era/era";
import { getStartingYearForPreset, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";

const bodySchema = z.object({
  offerId: z.string().min(1),
  sectorId: z.string().min(1),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const corp = resolved.corporation;

    const isCeo = isCeoActor(corp, auth.user);
    if (!isCeo && !auth.user.isAdmin) {
      return errorResponse(403, "Only this corporation's CEO may sign a defence requirement.");
    }

    const state = await getCachedGameStateCore(db);
    const currentTurn = state?.currentTurn ?? 1;
    const preset = state?.preset ?? DEFAULT_SEED_PRESET;
    const year =
      resolveGameYear(state ?? {}) ??
      getStartingYearForPreset(preset) + Math.floor((currentTurn - 1) / TURNS_PER_YEAR);

    const result = await signBoardOffer(db, {
      offerId: parsed.data.offerId,
      corporationId: corp._id,
      sectorId: parsed.data.sectorId,
      turn: currentTurn,
      year,
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({ success: true, contractId: result.contractId });
  } catch (error) {
    return handleRouteError(error, {
      request,
      route: "/api/corporations/[id]/defence-contracts/board",
    });
  }
}
