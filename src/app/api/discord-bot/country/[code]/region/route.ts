import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { checkRateLimit, rateLimitResponse, BOT_READ_LIMITS } from "@/lib/api/rateLimit";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";

import { officeLabel } from "@/lib/api/discordBotLabels";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { runtimeConfig } from "@/lib/config/runtime";

const BASE_URL = runtimeConfig.publicBaseUrlOrDefault();

// GET /api/discord-bot/country/[code]/region — Returns region/state info and current officials for the given country and region code.
// Auth: requireAdminOrApiKey
// Errors: 400, 401, 404
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    if (!requireBotToken(request)) {
      return errorResponse(401, "Unauthorized");
    }

    const rateLimit = checkRateLimit(
      "discord-bot:region",
      BOT_READ_LIMITS.maxRequests,
      BOT_READ_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(404, "Invalid country code");
    }

    const url = new URL(request.url);
    const regionCode = url.searchParams.get("id");

    if (!regionCode) {
      return errorResponse(400, "Must provide id");
    }

    const stateId = regionCode.toUpperCase();

    const db = await getDb();

    const state = await statesCollection(db).findOne(
      { _id: { $in: [stateId, `${countryId}_${stateId}`] }, countryId },
      { projection: { _id: 1, name: 1, region: 1, population: 1, votingSystem: 1 } }
    );

    if (!state) {
      return NextResponse.json({ found: false });
    }
    const officials = await electedOfficialsCollection(db)
      .find({ state: state._id, countryId })
      .toArray();

    // Filter parties by country to avoid cross-country collisions
    const partyIds = [
      ...new Set(officials.map((o) => o.party).filter((p): p is string => Boolean(p))),
    ];
    const partySeqIds = partyIds.map(Number).filter(Boolean);
    const parties = await politicalPartiesCollection(db)
      .find(
        { sequentialId: { $in: partySeqIds }, countryId },
        { projection: { sequentialId: 1, name: 1, color: 1 } }
      )
      .toArray();
    const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));

    return NextResponse.json({
      found: true,
      state: {
        id: state._id,
        name: state.name,
        region: state.region,
        population: state.population,
        votingSystem: state.votingSystem ?? "fptp",
        stateUrl: `${BASE_URL}/country/${countryId.toLowerCase()}/region/${state._id}`,
        officials: officials.map((o) => {
          const party = o.party ? partyMap.get(o.party) : null;
          return {
            officeType: o.officeType,
            officeLabel: officeLabel(countryId, o.officeType),
            characterId: o.characterId?.toString() ?? null,
            characterName: o.characterName ?? null,
            party: party?.name ?? (o.party === "independent" ? "Independent" : (o.party ?? null)),
            partyColor: party?.color ?? "#666666",
            isNPP: o.isNPP ?? false,
          };
        }),
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
