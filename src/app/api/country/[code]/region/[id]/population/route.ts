import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { RegionDemographics } from "@/lib/db/types/regionDemographics";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { regionDemographicsCollection } from "@/lib/db/repositories/regionDemographics";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

const num = (x: { value?: number } | undefined): number | null =>
  typeof x?.value === "number" && Number.isFinite(x.value) ? x.value : null;

// GET /api/country/[code]/region/[id]/population — live cohort vector + derived
// population metrics + census/seat context for one region (P1d-3).
// Auth: public. Errors: 400, 404.
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = id;
    const db = await getDb();

    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { _id: 1, name: 1, population: 1, houseDistricts: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    const [demo, metrics, gameState] = await Promise.all([
      regionDemographicsCollection(db).findOne({ _id: stateId }),
      macroMetricsCollection(db).findOne({ _id: stateId }),
      gameStateCollection(db).findOne({ _id: "current" }),
    ]);

    const pop = metrics?.population as Record<string, { value?: number } | undefined> | undefined;

    // Per-region seat change from the last census, when this state moved.
    const lastCensus = (
      gameState as {
        lastCensus?: {
          year: number;
          deltas?: Array<{ state: string; from: number; to: number; delta: number }>;
        };
      } | null
    )?.lastCensus;
    const myDelta = lastCensus?.deltas?.find((d) => d.state === stateId);
    const censusSeatChange = myDelta
      ? { year: lastCensus!.year, from: myDelta.from, to: myDelta.to, delta: myDelta.delta }
      : null;

    return NextResponse.json(
      {
        stateId,
        stateName: state.name,
        population: state.population ?? null,
        houseDistricts: state.houseDistricts ?? null,
        ages: demo?.ages ?? null,
        populationMetrics: {
          populationGrowth: num(pop?.populationGrowth),
          medianAge: num(pop?.medianAge),
          sexRatio: num(pop?.sexRatio),
          dependencyRatio: num(pop?.dependencyRatio),
          realizedMigrationRate: num(pop?.realizedMigrationRate),
          jobsLedMigration: num(pop?.jobsLedMigration),
        },
        censusSeatChange,
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
        },
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
