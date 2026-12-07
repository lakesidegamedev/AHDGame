import { requireAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { docketSponsors } from "@/lib/appropriations/docketSponsors";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import { loadSupplyDocket, SupplyDocketUnavailable } from "@/lib/appropriations/service";
import { canonicalRegionId, COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { statesCollection } from "@/lib/db/repositories/states";
import { getGameState } from "@/lib/gameState";
import { getDb } from "@/lib/mongodb";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    if (appropriationsStartTurn() === null) return errorResponse(404, "Docket unavailable");
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, countryId)) return errorResponse(404, "Country not found");
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const rawRegion = new URL(request.url).searchParams.get("state");
    const stateId = rawRegion === null ? undefined : canonicalRegionId(countryId, rawRegion);
    if (rawRegion !== null && !stateId) return errorResponse(404, "Region not found");
    const db = await getDb();
    const [world, region] = await Promise.all([
      getGameState(db),
      stateId
        ? statesCollection(db).findOne({ _id: stateId, countryId }, { projection: { name: 1 } })
        : null,
    ]);
    if (stateId && !region) return errorResponse(404, "Region not found");
    if (!world) return errorResponse(404, "World not found");
    const turn = world.currentTurn;
    const [docket, sponsors] = await Promise.all([
      loadSupplyDocket(db, { countryId, stateId }, turn),
      docketSponsors(db, countryId, stateId, auth.user.character, world.preset),
    ]);
    const view: SupplyDocketView = {
      docket,
      sponsors,
      turn,
      scopeName: region?.name ?? COUNTRY_CONFIGS[countryId].name,
    };
    return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof SupplyDocketUnavailable) return errorResponse(404, error.message);
    return handleRouteError(error);
  }
}
