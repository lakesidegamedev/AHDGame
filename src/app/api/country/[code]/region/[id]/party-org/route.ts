import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { getPartyHex } from "@/lib/utils/politics";
import { getPartyIdString } from "@/lib/db/partyLookup";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// GET /api/country/[code]/region/[id]/party-org — Return organization data for all parties in a region
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = id;

    const db = await getDb();

    // Verify state exists
    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    // Fetch parties filtered by country to avoid cross-country sequential ID
    // collisions. Exclude defunct (merged-away) parties — their tombstone is
    // retained for history but must not appear as an active org-building party.
    const parties = await politicalPartiesCollection(db)
      .find(
        { countryId, isDefunct: { $ne: true } },
        { projection: { sequentialId: 1, name: 1, abbreviation: 1, color: 1 } }
      )
      .sort({ isDefault: -1, memberCount: -1, name: 1 })
      .toArray();

    // Fetch existing party org records for this state
    const existingPartyOrg = await statePartyOrgCollection(db).find({ stateId }).toArray();

    // Create a map for quick lookup of existing org records
    const orgMap = new Map(existingPartyOrg.map((po) => [po.partyId, po]));

    // Build result for all parties, defaulting to 0 for those without records
    const result = parties.map((party) => {
      const partyIdStr = getPartyIdString(party);
      const existingOrg = orgMap.get(partyIdStr);

      if (existingOrg) {
        return {
          _id: existingOrg._id,
          stateId: existingOrg.stateId,
          partyId: existingOrg.partyId,
          organization: existingOrg.organization,
          partyName: party.name,
          partyAbbreviation: party.abbreviation,
          partyColor: getPartyHex(partyIdStr, party.color),
        };
      }

      // Party has no org record - return default values
      return {
        _id: `${stateId}_${partyIdStr}`,
        stateId,
        partyId: partyIdStr,
        organization: 0,
        partyName: party.name,
        partyAbbreviation: party.abbreviation,
        partyColor: party.color,
      };
    });

    return NextResponse.json({
      stateId,
      stateName: state.name,
      partyOrg: result,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
