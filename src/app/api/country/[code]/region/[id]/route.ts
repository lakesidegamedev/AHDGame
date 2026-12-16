import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { canonicalRegionId, COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { State } from "@/lib/db/types/state";
import { statesCollection } from "@/lib/db/repositories/states";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// GET /api/country/[code]/region/[id] — Return the state document for a region
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = canonicalRegionId(countryId, id);

    const db = await getDb();
    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      {
        projection: {
          cabinetFocusRevision: 1,
          _id: 1,
          countryId: 1,
          regionType: 1,
          regionalAccession: 1,
          parentRegionId: 1,
          name: 1,
          population: 1,
          votingEligiblePopulation: 1,
          workingAgePopulation: 1,
          militaryServicePopulation: 1,
          gdp: 1,
          capitalStock: 1,
          conflictCapacityApplied: 1,
          outputGap: 1,
          outputTrendGrowth: 1,
          legacyOutputGap: 1,
          realOutputStartTurn: 1,
          subhourStep: 1,
          subhourBase: 1,
          sectorRealizedRevenue: 1,
          sectorRealizedRevenueTurn: 1,
          sectorRealizedRevenueUnit: 1,
          sectorOutputEma: 1,
          sectorOutputSnapshots: 1,
          sectorRevenueEma: 1,
          sectorRevenueSnapshots: 1,
          corpGrowthInvestmentAnchor: 1,
          corpGrowthInvestmentTurn: 1,
          houseDistricts: 1,
          admittedYear: 1,
          stateSenateSeats: 1,
          politicalLean: 1,
          region: 1,
          bannerImage: 1,
          cachedEconomicLean: 1,
          cachedSocialLean: 1,
          demographicsLastUpdated: 1,
          votingSystem: 1,
          sectorSpecializations: 1,
          topSectorsCache: 1,
        } satisfies Record<keyof State, 1>,
      }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }
    return NextResponse.json(state, {
      headers: {
        "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400, no-transform",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
