import { z } from "zod";
import { requireAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import {
  listNationalDelegateCandidates,
  setNationalOmnibusDelegate,
} from "@/lib/appropriations/delegation";
import { usesNationalOmnibus } from "@/lib/appropriations/rules/countryBudgetProfile";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getDb } from "@/lib/mongodb";

const delegateBodySchema = z.strictObject({
  delegateCharacterId: z.string().min(1).nullable(),
});

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    if ((await resolveAppropriationsStartTurn()) === null)
      return errorResponse(404, "Docket unavailable");
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, countryId) || !usesNationalOmnibus({ countryId })) {
      return errorResponse(404, "Delegation unavailable");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const query = new URL(request.url).searchParams.get("q") ?? undefined;
    const db = await getDb();
    const world = await getCachedGameStateCore(db);
    const result = await listNationalDelegateCandidates(
      db,
      countryId,
      auth.user,
      query,
      world?.preset
    );
    return Response.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    if ((await resolveAppropriationsStartTurn()) === null)
      return errorResponse(404, "Docket unavailable");
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, countryId) || !usesNationalOmnibus({ countryId })) {
      return errorResponse(404, "Delegation unavailable");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, delegateBodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const world = await getCachedGameStateCore(db);
    if (!world) return errorResponse(404, "World not found");
    const result = await setNationalOmnibusDelegate(
      db,
      countryId,
      auth.user,
      parsed.data.delegateCharacterId,
      world.currentTurn,
      world.preset
    );
    return Response.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
