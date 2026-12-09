import { stateApprovalHistoryCollection } from "@/lib/db/repositories/stateApprovalHistory";
import { getActiveAddressModifiersByState } from "@/lib/utils/governmentApproval";
import { getActiveFairnessGapModifiers } from "@/lib/redistricting/fairnessApproval";
/**
 * GET /api/country/[code]/map/overview — Map overview data by country.
 *
 * Currently only UK is supported. Returns lean and approval data per region.
 * Moved from /api/uk/map/overview.
 */
import { NextResponse } from "next/server";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";

import { resolveGameYear } from "@/lib/era/era";
import { censusStateLean } from "@/lib/demographics/censusLean";
import { eraYearContextFromGameState } from "@/lib/era/context";
import { getUkEconomicLeanLabelHex, getSocialLeanLabelHex } from "@/lib/utils/politics";
import {
  BASE_APPROVAL,
  calculateStateApproval,
  computeNationalAveragesFromMetrics,
  loadElectorateGroups,
  weightingFor,
} from "@/lib/utils/governmentApproval";
import {
  isPoliticalApprovalCountry,
  loadPoliticalApprovalBases,
} from "@/lib/politicalLegislation/politicalApprovalProvider";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { State } from "@/lib/db/types/state";
import { statesCollection } from "@/lib/db/repositories/states";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { seatsCollection } from "@/lib/db/repositories/seats";
import type { Document } from "mongodb";

export interface MapRegionLean {
  regionId: string;
  name: string;
  economicLean: number;
  socialLean: number;
  economicColor: string;
  economicLabel: string;
  socialColor: string;
  socialLabel: string;
}

export interface MapOverviewResponse {
  lean: Record<string, MapRegionLean>;
  approval: Record<string, { approval: number }>;
  partyOrg?: Record<string, Record<string, number>>;
  npcSeats?: Record<string, number>;
}

/**
 * Countries whose map renders the labelled left/right lean colour scale.
 * Everything else renders neutral grey.
 *
 * NG is intentionally excluded: whether it should carry the scale is a
 * separate call.
 */
const LEAN_SCALE_COUNTRIES = new Set<CountryId>(["UK", "DE"]);

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) {
      return errorResponse(404, "Invalid country code");
    }

    // Currently only UK, CN, DE, and NG have map overview support
    if (
      !countryHasFeature("ukApi", countryId) &&
      !countryHasFeature("cnApi", countryId) &&
      !countryHasFeature("deApi", countryId) &&
      !countryHasFeature("ngApi", countryId)
    ) {
      return errorResponse(404, `Map overview not yet supported for ${config.name}`);
    }

    const db = await getDb();

    const [allStates, allDemographics] = await Promise.all([
      statesCollection(db)
        .find({ countryId })
        .project<Pick<State, "_id" | "name" | "cachedEconomicLean" | "cachedSocialLean">>({
          _id: 1,
          name: 1,
          cachedEconomicLean: 1,
          cachedSocialLean: 1,
        })
        .toArray(),
      stateDemographicsCollection(db).find({ countryId }).toArray(),
    ]);

    const stateIds = allStates.map((s) => s._id);
    const [allMetrics, presetDoc] = await Promise.all([
      // SP5: merged two-store view.
      findMergedRegionMetricsMany(db, { _id: { $in: stateIds } }),
      gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            preset: 1,
            currentYear: 1,
            currentTurn: 1,
            startingYear: 1,
          },
        }
      ),
    ]);
    // Era ruleset — keeps the map heatmap approval consistent with the region
    // hero / stored snapshot under non-2019 presets.
    const preset = (presetDoc?.preset as string | undefined) ?? null;
    // Live year for era-aware scoring; null while the flag is off (legacy path).
    const year = presetDoc ? resolveGameYear(presetDoc) : null;

    const demoByState = new Map(allDemographics.map((d) => [d._id, d]));

    const leanResult: Record<string, MapRegionLean> = {};

    for (const state of allStates) {
      const stateId = state._id;
      const demographics = demoByState.get(stateId);
      let economicLean: number;
      let socialLean: number;

      if (state.cachedEconomicLean != null && state.cachedSocialLean != null) {
        economicLean = state.cachedEconomicLean;
        socialLean = state.cachedSocialLean;
      } else if (demographics) {
        const calculated = censusStateLean(demographics, {
          countryId,
          stateId,
          preset,
          ...eraYearContextFromGameState(presetDoc),
        });
        economicLean = calculated.economicLean;
        socialLean = calculated.socialLean;
      } else {
        throw new Error(`No census electorate for ${countryId} region ${stateId}`);
      }

      const regionId = stateId;
      const useLeanScale = LEAN_SCALE_COUNTRIES.has(countryId);
      const econ = useLeanScale
        ? getUkEconomicLeanLabelHex(economicLean)
        : { color: "#888888", label: "Neutral" };
      const socialMeta = useLeanScale
        ? getSocialLeanLabelHex(socialLean)
        : { color: "#888888", label: "Neutral" };

      leanResult[regionId] = {
        regionId,
        name: state.name ?? stateId,
        economicLean,
        socialLean,
        economicColor: econ.color,
        economicLabel: econ.label,
        socialColor: socialMeta.color,
        socialLabel: socialMeta.label,
      };
    }

    // Compute approval per region — electorate-weighted (P6d), reusing the
    // already-loaded demographics (composite key matches weightingFor).
    const nationalAverages = computeNationalAveragesFromMetrics(allMetrics);
    const groupsByState = await loadElectorateGroups(db, { countryId });
    // SP4: playable countries score from the hybrid political base.
    const politicalBases = isPoliticalApprovalCountry(countryId, true)
      ? await loadPoliticalApprovalBases(db, countryId)
      : null;
    const storedApprovals = await stateApprovalHistoryCollection(db).find({ countryId }).toArray();
    const storedById = new Map(
      storedApprovals
        .filter((doc) => doc.lastSnapshotTurn != null)
        .map((doc) => [doc.stateId ?? doc._id, doc.approvalRating])
    );
    const addresses = await getActiveAddressModifiersByState(
      db,
      countryId,
      presetDoc?.currentTurn ?? 0
    );
    const fairness = await getActiveFairnessGapModifiers(db, countryId);
    const approvalResult: Record<string, { approval: number }> = {};
    for (const metrics of allMetrics) {
      const regionId = metrics._id;
      const approval =
        storedById.get(regionId) ??
        calculateStateApproval(
          metrics,
          nationalAverages,
          [
            ...(addresses.get(regionId) ?? []),
            ...(fairness.get(regionId) ?? []),
            ...(politicalBases?.regionalModifiersByRegion?.get(regionId) ?? []),
          ],
          weightingFor(groupsByState, countryId, String(regionId)),
          preset,
          year,
          isPoliticalApprovalCountry(countryId, true)
            ? (politicalBases?.byRegion.get(String(regionId)) ?? BASE_APPROVAL)
            : undefined,
          politicalBases?.modifiersByRegion?.get(String(regionId))
        );
      approvalResult[regionId] = { approval };
    }

    // Optional partyOrg overlay (config-driven): countries that opt in via
    // mapOverlay === "partyOrg" get per-region party organization and lower
    // chamber seat counts in the response. CN is the current consumer.
    let partyOrgResult: Record<string, Record<string, number>> | undefined;
    let npcSeatsResult: Record<string, number> | undefined;

    if (config.mapOverlay === "partyOrg") {
      const lowerChamberOfficeType = config.officeTypes.find(
        (o) => o.chamberKey === config.legislature.lowerChamber.key
      )?.key;

      const [partyOrgDocs, seatDocs] = await Promise.all([
        statePartyOrgCollection(db).find({ countryId }).toArray(),
        lowerChamberOfficeType
          ? seatsCollection<Document>(db)
              .find({ countryId, officeType: lowerChamberOfficeType })
              .toArray()
          : Promise.resolve([]),
      ]);

      partyOrgResult = {};
      for (const doc of partyOrgDocs) {
        const [stateId, partySeqId] = doc._id.split("_");
        if (!stateId || !partySeqId) continue;
        if (!partyOrgResult[stateId]) partyOrgResult[stateId] = {};
        partyOrgResult[stateId][partySeqId] = doc.organization ?? 0;
      }

      npcSeatsResult = {};
      for (const doc of seatDocs) {
        const stateId = doc.state;
        npcSeatsResult[stateId] = (npcSeatsResult[stateId] ?? 0) + (doc.totalSeats ?? 0);
      }
    }

    return NextResponse.json({
      lean: leanResult,
      approval: approvalResult,
      partyOrg: partyOrgResult,
      npcSeats: npcSeatsResult,
    } satisfies MapOverviewResponse);
  } catch (error) {
    return handleRouteError(error);
  }
}
