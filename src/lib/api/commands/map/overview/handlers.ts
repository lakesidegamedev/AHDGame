import {
  STATE_PRIMARY_SECTOR_MARGIN_BONUS,
  STATE_SECONDARY_SECTOR_MARGIN_BONUS,
} from "@/lib/constants/corporationsTables";
import { buildApportionment } from "@/lib/elections/apportionment";
import { computeMapOfficeholders } from "@/lib/map/officeholderService";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { computePartyOrgMap } from "@/lib/map/partyOrgService";
import { computeSenateMap } from "@/lib/map/senateService";
import { computeHouseMap } from "@/lib/map/houseService";
import { computeGovernorMap } from "@/lib/map/governorService";
import { computeApprovalMap } from "@/lib/map/approvalService";
import { computeLeanMap } from "@/lib/map/leanService";
import { computePresidentialMap } from "@/lib/map/presidentialService";
import { computeMomentumMap } from "@/lib/map/momentumService";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import { buildRegionRoster, filterPoliticalUsRoster } from "@/lib/map/rosterService";
import { loadUsPoliticalStateIds } from "@/lib/countries/us/politicalHome";

import type { MapSectorSpecializationState, MapOverviewResponse } from "@/lib/map/overviewTypes";
import type { State } from "@/lib/db/types/state";
import { statesCollection } from "@/lib/db/repositories/states";
import { isParliamentaryMapCountry } from "@/lib/world/mapVariant";

// Re-export for any consumer that still imports types from the route file.
// New consumers should import from "@/lib/map/overviewTypes".
export type { MapSectorSpecializationState, MapOverviewResponse } from "@/lib/map/overviewTypes";

function sectorSpecializationsFromStates(
  states: Array<Pick<State, "_id" | "name" | "sectorSpecializations">>
): Record<string, MapSectorSpecializationState> {
  const result: Record<string, MapSectorSpecializationState> = {};
  for (const state of states) {
    const spec = state.sectorSpecializations;
    if (!spec) continue;
    result[state._id] = {
      primary: spec.primary,
      primaryLabel: OPERATING_SECTOR_TYPE_LABELS[spec.primary],
      secondary: spec.secondary,
      secondaryLabel: OPERATING_SECTOR_TYPE_LABELS[spec.secondary],
      tooltip: [
        state.name,
        `Primary: ${OPERATING_SECTOR_TYPE_LABELS[spec.primary]} (+${STATE_PRIMARY_SECTOR_MARGIN_BONUS}pp)`,
        `Secondary: ${OPERATING_SECTOR_TYPE_LABELS[spec.secondary]} (+${STATE_SECONDARY_SECTOR_MARGIN_BONUS}pp)`,
      ],
    };
  }
  return result;
}

// GET /api/map/overview — Returns map overlay data (party org, senate, house, governor, approval, lean, presidential) for a given country.
// Auth: public
// Errors: 400
export async function GET(request: Request) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const rawCountryId = (searchParams.get("countryId") || "US").toUpperCase();
    if (!(rawCountryId in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Invalid country code");
    }
    const countryId = rawCountryId as CountryId;
    if (searchParams.get("mode") === "momentum") {
      return NextResponse.json(await computeMomentumMap(db, countryId), {
        headers: { "Cache-Control": "no-store, no-transform" },
      });
    }

    // Live region roster (drives the nation map's list / names / seat counts) —
    // read straight from the country's owned states so it follows ownership and
    // future cross-country transfers.
    const rosterStatesPromise = statesCollection(db)
      .find(
        { countryId },
        {
          projection: {
            _id: 1,
            name: 1,
            houseDistricts: 1,
            region: 1,
            population: 1,
            sectorSpecializations: 1,
          },
        }
      )
      .toArray();
    // The US political-state lookup is independent of the roster read.
    const [rosterStates, usPolitical] = await Promise.all([
      rosterStatesPromise,
      countryId === COUNTRY_CONFIGS.US.id ? loadUsPoliticalStateIds(db) : Promise.resolve(null),
    ]);
    let regions = buildRegionRoster(rosterStates);

    if (usPolitical) {
      // Era gate: Alaska/Hawaii under 1953-default are owned territories with
      // zero House seats. Leaving them on the roster paints vacant "states" on
      // the nation map; keep only political states (48 until admission).
      const { politicalIds, admittedIds, preset, currentYear } = usPolitical;
      const electoralVotesByState = buildApportionment(
        Object.fromEntries(rosterStates.map((s) => [s._id, s.houseDistricts])),
        preset,
        currentYear,
        admittedIds
      ).electoralVotes;
      regions = filterPoliticalUsRoster(regions, politicalIds);

      const [
        partyOrg,
        senate,
        house,
        governor,
        approval,
        lean,
        presidentialData,
        sectorSpecializations,
        officeholders,
      ] = await Promise.all([
        computePartyOrgMap(db, "US"),
        computeSenateMap(db, "US"),
        computeHouseMap(db, "US"),
        computeGovernorMap(db, "US"),
        computeApprovalMap(db, "US"),
        computeLeanMap(db, "US"),
        computePresidentialMap(db, "US"),
        sectorSpecializationsFromStates(rosterStates),
        computeMapOfficeholders(
          db,
          countryId,
          regions.map((r) => r.id)
        ),
      ]);

      const {
        presidential,
        presidentialElectoralVotes,
        presidentialCandidateNames,
        presidentialCandidateParties,
        presidentialCandidateColors,
        totalElectoralVotes,
      } = presidentialData;

      return NextResponse.json({
        officeholders,
        electoralVotesByState,
        partyOrg,
        senate,
        house,
        governor,
        approval,
        lean,
        presidential,
        ...(presidentialElectoralVotes && presidentialCandidateNames && presidentialCandidateParties
          ? {
              presidentialElectoralVotes,
              presidentialCandidateNames,
              presidentialCandidateParties,
              presidentialCandidateColors,
            }
          : {}),
        sectorSpecializations,
        totalElectoralVotes,
        regions,
      } satisfies MapOverviewResponse);
    }

    if (countryId === COUNTRY_CONFIGS.UK.id) {
      const [partyOrg, commons, approval, lean, sectorSpecializations] = await Promise.all([
        computePartyOrgMap(db, "UK"),
        computeHouseMap(db, "UK"),
        computeApprovalMap(db, "UK"),
        computeLeanMap(db, "UK"),
        sectorSpecializationsFromStates(rosterStates),
      ]);

      return NextResponse.json({
        partyOrg,
        senate: {},
        house: {},
        governor: {},
        approval,
        lean,
        presidential: {},
        commons,
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    if (countryId === COUNTRY_CONFIGS.DE.id) {
      const [partyOrg, house, approval, lean, sectorSpecializations] = await Promise.all([
        computePartyOrgMap(db, "DE"),
        computeHouseMap(db, "DE"),
        computeApprovalMap(db, "DE"),
        computeLeanMap(db, "DE"),
        sectorSpecializationsFromStates(rosterStates),
      ]);

      return NextResponse.json({
        partyOrg,
        senate: {},
        house,
        governor: {},
        approval,
        lean,
        presidential: {},
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    if (countryId === COUNTRY_CONFIGS.JP.id) {
      const [partyOrg, house, senate, governor, approval, lean, sectorSpecializations] =
        await Promise.all([
          computePartyOrgMap(db, "JP"),
          computeHouseMap(db, "JP"),
          computeSenateMap(db, "JP"),
          computeGovernorMap(db, "JP"),
          computeApprovalMap(db, "JP"),
          computeLeanMap(db, "JP"),
          sectorSpecializationsFromStates(rosterStates),
        ]);

      return NextResponse.json({
        partyOrg,
        senate,
        house,
        governor,
        approval,
        lean,
        presidential: {},
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    if (countryId === COUNTRY_CONFIGS.BR.id) {
      const [partyOrg, house, senate, approval, lean, sectorSpecializations] = await Promise.all([
        computePartyOrgMap(db, "BR"),
        computeHouseMap(db, "BR"),
        computeSenateMap(db, "BR"),
        computeApprovalMap(db, "BR"),
        computeLeanMap(db, "BR"),
        sectorSpecializationsFromStates(rosterStates),
      ]);

      return NextResponse.json({
        partyOrg,
        senate,
        house,
        governor: {},
        approval,
        lean,
        presidential: {},
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    if (countryId === COUNTRY_CONFIGS.CN.id) {
      const [partyOrg, house, approval, lean, sectorSpecializations] = await Promise.all([
        computePartyOrgMap(db, "CN"),
        computeHouseMap(db, "CN"),
        computeApprovalMap(db, "CN"),
        computeLeanMap(db, "CN"),
        sectorSpecializationsFromStates(rosterStates),
      ]);

      return NextResponse.json({
        partyOrg,
        senate: {},
        house,
        governor: {},
        approval,
        lean,
        presidential: {},
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    if (countryId === COUNTRY_CONFIGS.NG.id) {
      const [partyOrg, house, senate, governor, approval, lean, sectorSpecializations] =
        await Promise.all([
          computePartyOrgMap(db, "NG"),
          computeHouseMap(db, "NG"),
          computeSenateMap(db, "NG"),
          computeGovernorMap(db, "NG"),
          computeApprovalMap(db, "NG"),
          computeLeanMap(db, "NG"),
          sectorSpecializationsFromStates(rosterStates),
        ]);

      return NextResponse.json({
        partyOrg,
        senate,
        house,
        governor,
        approval,
        lean,
        presidential: {},
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    // Any other country with a parliamentary map: party org, lower house,
    // regional executives, approval and lean, all read generically.
    if (isParliamentaryMapCountry(countryId)) {
      const [partyOrg, house, governor, approval, lean, sectorSpecializations] = await Promise.all([
        computePartyOrgMap(db, countryId),
        computeHouseMap(db, countryId),
        computeGovernorMap(db, countryId),
        computeApprovalMap(db, countryId),
        computeLeanMap(db, countryId),
        sectorSpecializationsFromStates(rosterStates),
      ]);

      return NextResponse.json({
        partyOrg,
        senate: {},
        house,
        governor,
        approval,
        lean,
        presidential: {},
        sectorSpecializations,
        regions,
      } satisfies MapOverviewResponse);
    }

    const sectorSpecializations = COUNTRY_CONFIGS[countryId]
      ? sectorSpecializationsFromStates(rosterStates)
      : {};

    return NextResponse.json({
      partyOrg: {},
      senate: {},
      house: {},
      governor: {},
      approval: {},
      lean: {},
      presidential: {},
      sectorSpecializations,
      regions,
    } satisfies MapOverviewResponse);
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/map/overview" });
  }
}
