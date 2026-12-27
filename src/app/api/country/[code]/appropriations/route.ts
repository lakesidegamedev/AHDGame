import { requireAuth } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import {
  resolveAppropriationsStartTurn,
  withAppropriationsFlags,
} from "@/lib/appropriations/runtimeFlag";
import { docketSponsorsAndAuthority } from "@/lib/appropriations/docketSponsors";
import type { SupplyDocketView } from "@/lib/appropriations/docketView";
import { loadNationalSupplyExpirationSummary } from "@/lib/appropriations/expiration";
import { resolveFallbackNationalSupplyPrograms } from "@/lib/appropriations/fallbackSupplyPrograms";
import { loadOmnibusFiscalContext } from "@/lib/appropriations/omnibusContext";
import { enrichSupplyStatementWithBonuses } from "@/lib/appropriations/programBonuses";
import {
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { loadSupplyDocket, SupplyDocketUnavailable } from "@/lib/appropriations/service";
import { canonicalRegionId, COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { statesCollection } from "@/lib/db/repositories/states";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getDb } from "@/lib/mongodb";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    if ((await resolveAppropriationsStartTurn()) === null)
      return errorResponse(404, "Docket unavailable");
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, countryId)) return errorResponse(404, "Country not found");
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const rawRegion = new URL(request.url).searchParams.get("state");
    const stateId = rawRegion === null ? undefined : canonicalRegionId(countryId, rawRegion);
    if (rawRegion !== null && !stateId) return errorResponse(404, "Region not found");
    const db = await getDb();
    const [world, region] = await Promise.all([
      getCachedGameStateCore(db),
      stateId
        ? statesCollection(db).findOne({ _id: stateId, countryId }, { projection: { name: 1 } })
        : null,
    ]);
    if (stateId && !region) return errorResponse(404, "Region not found");
    if (!world) return errorResponse(404, "World not found");
    const turn = world.currentTurn;
    return await withAppropriationsFlags(db, async () => {
      const fallbackSupplyPrograms = await resolveFallbackNationalSupplyPrograms(db, {
        countryId,
        stateId,
      });
      const isNationalOmnibus = usesNationalOmnibus({ countryId, stateId });
      const [docket, sponsorInfo, supplyExpiration, runtimeOffices] = await Promise.all([
        fallbackSupplyPrograms
          ? loadSupplyDocket(db, { countryId, stateId }, turn, fallbackSupplyPrograms)
          : loadSupplyDocket(db, { countryId, stateId }, turn),
        docketSponsorsAndAuthority(
          db,
          countryId,
          stateId,
          auth.user.character,
          world.preset,
          auth.user.isAdmin
        ),
        isNationalOmnibus
          ? loadNationalSupplyExpirationSummary(db, countryId, turn, world.preset)
          : Promise.resolve(null),
        isNationalOmnibus
          ? loadRuntimeCountryOffices(db, countryId, world.preset)
          : Promise.resolve(null),
      ]);
      const budgetProfile =
        isNationalOmnibus && runtimeOffices
          ? resolveNationalBudgetProfile(countryId, runtimeOffices.config)
          : undefined;
      const enactedProgramIds = new Set(docket.programs.map((program) => program.programId));
      const [enrichedStatement, omnibusFiscal] = await Promise.all([
        enrichSupplyStatementWithBonuses(db, { countryId, stateId }, docket.statement),
        isNationalOmnibus
          ? loadOmnibusFiscalContext(db, countryId, enactedProgramIds)
          : Promise.resolve(null),
      ]);
      const view: SupplyDocketView = {
        docket: { ...docket, statement: enrichedStatement },
        sponsors: sponsorInfo.sponsors,
        ...(budgetProfile ? { budgetProfile } : {}),
        ...(sponsorInfo.omnibusAuthority ? { omnibusAuthority: sponsorInfo.omnibusAuthority } : {}),
        ...(supplyExpiration ? { supplyExpiration } : {}),
        ...(omnibusFiscal ? { omnibusFiscal } : {}),
        turn,
        scopeName: region?.name ?? COUNTRY_CONFIGS[countryId].name,
      };
      return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
    });
  } catch (error) {
    if (error instanceof SupplyDocketUnavailable) return errorResponse(404, error.message);
    return handleRouteError(error);
  }
}
