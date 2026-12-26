/**
 * GET /api/country/[code]/states — Return all states/regions for a country.
 * Used for corporation relocation dropdown and other state selection UIs.
 */
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { State } from "@/lib/db/types/state";
import { statesCollection } from "@/lib/db/repositories/states";

const STATES_CACHE_TTL_MS = 60_000;
const statesCache = new Map<
  string,
  { expiresAt: number; states: Array<{ id: string; name: string }> }
>();

/** Test / admin seam: drop cached state lists. */
export function invalidateCountryStatesCache(): void {
  statesCache.clear();
}

// GET /api/country/[code]/states - Return all states/regions for a country
// Auth: public
// Errors: 400
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;

    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const db = await getDb();
    const canCache = typeof db.databaseName === "string" && db.databaseName.length > 0;
    const key = `${db.databaseName}:${countryId}`;
    const now = Date.now();
    const cached = canCache ? statesCache.get(key) : undefined;
    let mapped: Array<{ id: string; name: string }>;
    if (cached && now < cached.expiresAt) {
      mapped = cached.states;
    } else {
      const states = await statesCollection(db)
        .find({ countryId })
        .project<{ _id: string; name: string }>({ _id: 1, name: 1 })
        .toArray();
      mapped = states.map((s) => ({
        id: s._id,
        name: s.name,
      }));
      if (canCache) {
        statesCache.set(key, { expiresAt: now + STATES_CACHE_TTL_MS, states: mapped });
      }
    }

    return NextResponse.json(
      { states: mapped },
      { headers: { "Cache-Control": "public, max-age=3600, s-maxage=3600" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
