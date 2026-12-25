import {
  STATE_PRIMARY_SECTOR_MARGIN_BONUS,
  STATE_SECONDARY_SECTOR_MARGIN_BONUS,
} from "@/lib/constants/corporationsTables";
import { buildApportionment } from "@/lib/elections/apportionment";
import { computeMapOfficeholders } from "@/lib/map/officeholderService";
import { NextResponse } from "next/server";
import type { Db } from "mongodb";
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
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";

import type { MapSectorSpecializationState, MapOverviewResponse } from "@/lib/map/overviewTypes";
import type { State } from "@/lib/db/types/state";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isParliamentaryMapCountry } from "@/lib/world/mapVariant";

// Re-export for any consumer that still imports types from the route file.
// New consumers should import from "@/lib/map/overviewTypes".
export type { MapSectorSpecializationState, MapOverviewResponse } from "@/lib/map/overviewTypes";

const MAP_OVERVIEW_TTL_MS = 30_000;
const mapOverviewCache = new Map<string, { expiresAt: number; data: MapOverviewResponse }>();
const mapOverviewInflight = new Map<string, Promise<MapOverviewResponse>>();

/** Test / admin seam: drop cached map overview payloads. */
export function invalidateMapOverviewCache(databaseName?: string): void {
  if (!databaseName) {
    mapOverviewCache.clear();
    mapOverviewInflight.clear();
    return;
  }
  const prefix = `${databaseName}:`;
  for (const key of mapOverviewCache.keys()) {
    if (key.startsWith(prefix)) mapOverviewCache.delete(key);
  }
  for (const key of mapOverviewInflight.keys()) {
    if (key.startsWith(prefix)) mapOverviewInflight.delete(key);
  }
}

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

async function computeMapOverview(db: Db, countryId: CountryId): Promise<MapOverviewResponse> {
  const lowerOfficeType = getLowerChamberOfficeType(countryId);
  const officialCountryFilter =
    countryId === COUNTRY_CONFIGS.US.id
      ? { $or: [{ countryId }, { countryId: { $exists: false } }] }
      : { countryId };

  const isMapCountry =
    countryId === COUNTRY_CONFIGS.US.id ||
    countryId === COUNTRY_CONFIGS.UK.id ||
    countryId === COUNTRY_CONFIGS.DE.id ||
    countryId === COUNTRY_CONFIGS.JP.id ||
    countryId === COUNTRY_CONFIGS.BR.id ||
    countryId === COUNTRY_CONFIGS.CN.id ||
    countryId === COUNTRY_CONFIGS.NG.id ||
    isParliamentaryMapCountry(countryId);

  const [rosterStates, usPolitical, parties, partyOrgs, officials, gameState] = await Promise.all([
    statesCollection(db)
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
            cachedEconomicLean: 1,
            cachedSocialLean: 1,
          },
        }
      )
      .toArray(),
    countryId === COUNTRY_CONFIGS.US.id ? loadUsPoliticalStateIds(db) : Promise.resolve(null),
    isMapCountry
      ? politicalPartiesCollection(db)
          .find({ countryId }, { projection: { sequentialId: 1, name: 1, color: 1 } })
          .toArray()
      : Promise.resolve([]),
    isMapCountry
      ? statePartyOrgCollection(db)
          .find({ countryId }, { projection: { stateId: 1, partyId: 1, organization: 1 } })
          .toArray()
      : Promise.resolve([]),
    isMapCountry
      ? electedOfficialsCollection(db)
          .find(
            {
              officeType: { $in: ["senate", lowerOfficeType, "governor"] },
              ...officialCountryFilter,
            },
            {
              projection: {
                _id: 1,
                state: 1,
                officeType: 1,
                senateClass: 1,
                characterId: 1,
                nppId: 1,
                characterName: 1,
                party: 1,
                seatsHeld: 1,
                countryId: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    isMapCountry
      ? gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: { preset: 1, currentYear: 1, startingYear: 1 } }
        )
      : Promise.resolve(null),
  ]);

  const needsDemographics =
    isMapCountry &&
    rosterStates.some((s) => s.cachedEconomicLean == null || s.cachedSocialLean == null);
  const demographics = needsDemographics
    ? await stateDemographicsCollection(db).find({ countryId }).toArray()
    : [];

  let regions = buildRegionRoster(rosterStates);
  const sectorSpecializations = COUNTRY_CONFIGS[countryId]
    ? sectorSpecializationsFromStates(rosterStates)
    : {};

  if (usPolitical) {
    const { politicalIds, admittedIds, preset, currentYear } = usPolitical;
    const electoralVotesByState = buildApportionment(
      Object.fromEntries(rosterStates.map((s) => [s._id, s.houseDistricts])),
      preset,
      currentYear,
      admittedIds
    ).electoralVotes;
    regions = filterPoliticalUsRoster(regions, politicalIds);

    const [partyOrg, senate, house, governor, approval, lean, presidentialData, officeholders] =
      await Promise.all([
        computePartyOrgMap(db, "US", { parties, partyOrgs }),
        computeSenateMap(db, "US", { parties, officials }),
        computeHouseMap(db, "US", { parties, officials }),
        computeGovernorMap(db, "US", { parties, officials }),
        computeApprovalMap(db, "US", { states: rosterStates }),
        computeLeanMap(db, "US", { states: rosterStates, demographics, gameState }),
        computePresidentialMap(db, "US", { parties, states: rosterStates, gameState }),
        computeMapOfficeholders(
          db,
          countryId,
          regions.map((r) => r.id),
          { parties, officials }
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

    return {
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
    } satisfies MapOverviewResponse;
  }

  if (countryId === COUNTRY_CONFIGS.UK.id) {
    const [partyOrg, commons, approval, lean] = await Promise.all([
      computePartyOrgMap(db, "UK", { parties, partyOrgs }),
      computeHouseMap(db, "UK", { parties, officials }),
      computeApprovalMap(db, "UK", { states: rosterStates }),
      computeLeanMap(db, "UK", { states: rosterStates, demographics, gameState }),
    ]);

    return {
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
    } satisfies MapOverviewResponse;
  }

  if (countryId === COUNTRY_CONFIGS.DE.id || countryId === COUNTRY_CONFIGS.CN.id) {
    const [partyOrg, house, approval, lean] = await Promise.all([
      computePartyOrgMap(db, countryId, { parties, partyOrgs }),
      computeHouseMap(db, countryId, { parties, officials }),
      computeApprovalMap(db, countryId, { states: rosterStates }),
      computeLeanMap(db, countryId, { states: rosterStates, demographics, gameState }),
    ]);

    return {
      partyOrg,
      senate: {},
      house,
      governor: {},
      approval,
      lean,
      presidential: {},
      sectorSpecializations,
      regions,
    } satisfies MapOverviewResponse;
  }

  if (countryId === COUNTRY_CONFIGS.JP.id || countryId === COUNTRY_CONFIGS.NG.id) {
    const [partyOrg, house, senate, governor, approval, lean] = await Promise.all([
      computePartyOrgMap(db, countryId, { parties, partyOrgs }),
      computeHouseMap(db, countryId, { parties, officials }),
      computeSenateMap(db, countryId, { parties, officials }),
      computeGovernorMap(db, countryId, { parties, officials }),
      computeApprovalMap(db, countryId, { states: rosterStates }),
      computeLeanMap(db, countryId, { states: rosterStates, demographics, gameState }),
    ]);

    return {
      partyOrg,
      senate,
      house,
      governor,
      approval,
      lean,
      presidential: {},
      sectorSpecializations,
      regions,
    } satisfies MapOverviewResponse;
  }

  if (countryId === COUNTRY_CONFIGS.BR.id) {
    const [partyOrg, house, senate, approval, lean] = await Promise.all([
      computePartyOrgMap(db, "BR", { parties, partyOrgs }),
      computeHouseMap(db, "BR", { parties, officials }),
      computeSenateMap(db, "BR", { parties, officials }),
      computeApprovalMap(db, "BR", { states: rosterStates }),
      computeLeanMap(db, "BR", { states: rosterStates, demographics, gameState }),
    ]);

    return {
      partyOrg,
      senate,
      house,
      governor: {},
      approval,
      lean,
      presidential: {},
      sectorSpecializations,
      regions,
    } satisfies MapOverviewResponse;
  }

  if (isParliamentaryMapCountry(countryId)) {
    const [partyOrg, house, governor, approval, lean] = await Promise.all([
      computePartyOrgMap(db, countryId, { parties, partyOrgs }),
      computeHouseMap(db, countryId, { parties, officials }),
      computeGovernorMap(db, countryId, { parties, officials }),
      computeApprovalMap(db, countryId, { states: rosterStates }),
      computeLeanMap(db, countryId, { states: rosterStates, demographics, gameState }),
    ]);

    return {
      partyOrg,
      senate: {},
      house,
      governor,
      approval,
      lean,
      presidential: {},
      sectorSpecializations,
      regions,
    } satisfies MapOverviewResponse;
  }

  return {
    partyOrg: {},
    senate: {},
    house: {},
    governor: {},
    approval: {},
    lean: {},
    presidential: {},
    sectorSpecializations,
    regions,
  } satisfies MapOverviewResponse;
}

/** Shared cached loader used by both GET /api/map/overview and SSR map pages. */
export async function loadMapOverview(db: Db, countryId: CountryId): Promise<MapOverviewResponse> {
  if (typeof db.databaseName !== "string" || db.databaseName.length === 0) {
    return computeMapOverview(db, countryId);
  }
  const key = `${db.databaseName}:${countryId}`;
  const now = Date.now();
  const cached = mapOverviewCache.get(key);
  if (cached && now < cached.expiresAt) return cached.data;
  const inflight = mapOverviewInflight.get(key);
  if (inflight) return inflight;
  const promise = computeMapOverview(db, countryId)
    .then((data) => {
      mapOverviewCache.set(key, { expiresAt: Date.now() + MAP_OVERVIEW_TTL_MS, data });
      return data;
    })
    .finally(() => {
      mapOverviewInflight.delete(key);
    });
  mapOverviewInflight.set(key, promise);
  return promise;
}

// GET /api/map/overview - Returns map overlay data (party org, senate, house, governor, approval, lean, presidential) for a given country.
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

    return NextResponse.json(await loadMapOverview(db, countryId));
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/map/overview" });
  }
}
