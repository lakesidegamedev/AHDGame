import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { isResetV2Country, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import type { ResetCountry } from "@/lib/resetLegislation/fundingOwner";
import { loadReviewedLawCatalog } from "@/lib/resetLegislation/loadReviewedCatalog";
import {
  resetTaxBaseTypeIds,
  resetTaxesFor,
  resetTaxesForWorld,
} from "@/lib/resetLegislation/taxCatalog";
import { eraYearContextFromGameState } from "@/lib/era/context";
import { primaryMetrics } from "@/lib/resetMetrics/catalog";
import { playerMetricDescription } from "@/lib/resetMetrics/presentation";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { isUniversalTaxKey } from "@/lib/budget/rules/universalTaxes";
import { resolveUniversalTaxesFromGameState } from "@/lib/budget/taxSuiteFlag";
import { minimumWageLawOn } from "@/lib/labour/rules/minimumWageLaw";
import type { CountryId } from "@/lib/constants/countries";

const querySchema = z
  .object({
    scope: z.enum(["national", "regional"]).default("national"),
    regionId: z.string().min(1).max(24).optional(),
  })
  .refine((query) => (query.scope === "regional") === Boolean(query.regionId), {
    message: "Regional catalogs require a regionId",
  });
export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const country = (await context.params).code.toUpperCase();
    if (!isResetV2Country(country)) {
      return errorResponse(404, "Legislation v2 is not available here");
    }
    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      scope: url.searchParams.get("scope") ?? undefined,
      regionId: url.searchParams.get("regionId") ?? undefined,
    });
    if (!parsed.success) {
      return errorResponse(400, parsed.error.issues[0]?.message);
    }
    const db = await getDb();
    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          resetWorldId: 1,
          currentYear: 1,
          currentTurn: 1,
          startingYear: 1,
          metricsSystemVersion: 1,
          legislationSystemVersion: 1,
          resetVersionSeeds: 1,
          universalTaxesEnabled: 1,
        },
      }
    );
    if (
      !gameState?.resetWorldId ||
      resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).legislation !== "v2"
    ) {
      return errorResponse(409, "Legislation v2 is not enabled");
    }
    const year = eraYearContextFromGameState(gameState).year ?? gameState.startingYear ?? 1991;
    const scope = parsed.data.scope;
    const families = await loadReviewedLawCatalog({
      db,
      worldId: gameState.resetWorldId,
      country: country as ResetCountry,
      scope,
      year,
      ...(parsed.data.regionId ? { regionId: parsed.data.regionId } : {}),
    });
    const usedMetricIds = new Set(families.flatMap((family) => family.primaryMetricIds));
    const universalTaxesActive = resolveUniversalTaxesFromGameState(gameState);
    const catalogTaxes = resetTaxesFor(country as ResetCountry, scope).filter(
      (tax) => universalTaxesActive || scope !== "national" || !isUniversalTaxKey(tax.taxType)
    );
    const [presentTaxTypes, nationalBudget, gameConfig] = await Promise.all([
      legislationTypesCollection(db)
        .find({ _id: { $in: resetTaxBaseTypeIds(catalogTaxes) } }, { projection: { _id: 1 } })
        .toArray(),
      scope === "national"
        ? federalBudgetCollection(db).findOne(
            { _id: getNationalBudgetId(country as CountryId) },
            { projection: { gdp: 1, gdpSmoothed: 1 } }
          )
        : Promise.resolve(null),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { minimumWageLawStage: 1, fundedMonopolyCharge: 1 } }
      ),
    ]);
    const activeLevers = {
      wageFloor: minimumWageLawOn(gameConfig?.minimumWageLawStage),
      monopolyCharge: gameConfig?.fundedMonopolyCharge !== false,
    };
    const nationalGdpLocal = nationalBudget
      ? nationalBudget.gdpSmoothed || nationalBudget.gdp || undefined
      : undefined;
    const taxes = resetTaxesForWorld(
      catalogTaxes,
      new Set(presentTaxTypes.map((type) => String(type._id)))
    );
    return NextResponse.json({
      country,
      scope,
      year,
      ...(typeof nationalGdpLocal === "number" && nationalGdpLocal > 0 ? { nationalGdpLocal } : {}),
      regionId: parsed.data.regionId ?? null,
      activeLevers,
      balanceNotice:
        "Game-calibrated provisional estimates are used where reviewed historical values are unavailable.",
      families,
      metrics: primaryMetrics
        .filter((metric) => usedMetricIds.has(metric.id))
        .map((metric) => ({
          id: metric.id,
          name: metric.name,
          description: playerMetricDescription(metric),
        })),
      taxes,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
