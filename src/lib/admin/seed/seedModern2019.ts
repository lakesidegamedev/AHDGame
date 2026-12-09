import { ObjectId, type Db } from "mongodb";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { prunePresetMismatchedDefaultParties } from "@/lib/seeds/ensureDefaultParties";
import { getCountryLayer1Model, buildModelRegionDemographics } from "@/lib/seeds/international";
import { getSuccessor1991Model } from "@/lib/seeds/international/successor1991";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import { metricsToBaselines } from "./seedModernTransitionCountries";
import { PARTY_ROSTERS_2019 } from "@/lib/seeds/partyRosters2019";
import { modernMetrics2019 } from "@/lib/seeds/reference/modernMetrics2019";
import {
  modernRegions2019,
  type Modern2019CountryId,
} from "@/lib/seeds/reference/modernRegions2019";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import type { Document } from "mongodb";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";
import { stateMetricsCollection } from "@/lib/db/repositories/stateMetrics";

const COUNTRY_IDS = [
  "RU",
  "PL",
  "HU",
  "RO",
  "BG",
] as const satisfies readonly Modern2019CountryId[];

/**
 * Post-Soviet democratic substrate for the 2019 world. The 1953/1979
 * one-party writers remain era-gated. This writer owns only the five countries
 * whose 2019 NPP registration previously had no regions, parties or metrics.
 * It runs before region-derived and election seed stages.
 */
export async function seedModern2019(
  db: Db,
  reset: boolean,
  log: (message: string) => void,
  preset: string
): Promise<void> {
  if (preset !== "2019-default") return;
  for (const countryId of COUNTRY_IDS) {
    const regions = modernRegions2019(countryId);
    const metrics = modernMetrics2019(countryId);
    const partySeeds = PARTY_ROSTERS_2019[countryId];
    if (!partySeeds?.length) throw new Error(`Missing 2019 ${countryId} party roster`);
    const now = new Date();

    if (reset) {
      await statesCollection(db).deleteMany({ countryId });
      await stateDemographicsCollection(db).deleteMany({ countryId });
      await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId });
      await statePartyOrgCollection(db).deleteMany({ countryId });
      await macroMetricsCollection(db).deleteMany({ _id: { $in: regions.map((r) => r._id) } });
      await stateMetricsCollection(db).deleteMany({ _id: { $in: regions.map((r) => r._id) } });
      await stateBaselinesCollection(db).deleteMany({
        _id: { $in: regions.map((r) => String(r._id)) },
      });
    }

    await statesCollection(db).bulkWrite(
      regions.map(({ _id, ...data }) => ({
        updateOne: { filter: { _id }, update: { $set: data }, upsert: true },
      }))
    );
    await writeSplitMetricsBulk(db, metrics);
    const baselines = metricsToBaselines(metrics);
    await stateBaselinesCollection(db).bulkWrite(
      baselines.map(({ _id, ...data }) => ({
        updateOne: { filter: { _id }, update: { $set: data }, upsert: true },
      }))
    );

    // RU/PL/HU/RO use the modern democratic voter model. Bulgaria's
    // five-region geometry currently has only the 1991 transition model, which
    // is an explicit fallback rather than a reintroduced communist model.
    const model = countryHasFeature("bgAdmin", countryId)
      ? getSuccessor1991Model("BG")
      : getCountryLayer1Model(countryId, "2027");
    if (!model) throw new Error(`Missing democratic voter model for ${countryId}`);
    const demographics = buildModelRegionDemographics(model);
    if (demographics.length !== regions.length)
      throw new Error(`2019 ${countryId} demographic regions do not match seeded regions`);
    await stateDemographicsCollection(db).bulkWrite(
      demographics.map(({ _id, ...data }) => ({
        updateOne: { filter: { _id }, update: { $set: data }, upsert: true },
      }))
    );

    await prunePresetMismatchedDefaultParties(db, partySeeds, preset);
    for (const seed of partySeeds) {
      const { seedOrder: _order, validForPresets: _presets, ...data } = seed;
      void _order;
      void _presets;
      const collection = politicalPartiesCollection(db);
      const existing = await collection.findOne({ countryId, name: seed.name });
      if (existing && !existing.isDefault) continue;
      if (existing) {
        await collection.updateOne(
          { _id: existing._id },
          { $set: { ...data, tier: resolveSeedPartyTier(seed, preset), updatedAt: now } }
        );
      } else {
        await collection.insertOne({
          _id: new ObjectId(),
          sequentialId: await getNextSequentialId(db, "party", countryId),
          ...data,
          tier: resolveSeedPartyTier(seed, preset),
          transactionApprovalMode: data.transactionApprovalMode ?? "double",
          createdAt: now,
          updatedAt: now,
        } as PoliticalParty);
      }
    }
    const parties = await politicalPartiesCollection(db)
      .find({ countryId, isDefault: true })
      .toArray();
    for (const region of regions) {
      for (const party of parties) {
        const partyId = String(party.sequentialId);
        await statePartyOrgCollection(db).updateOne(
          { _id: `${region._id}_${partyId}` },
          {
            $set: { countryId, stateId: String(region._id), partyId, updatedAt: now },
            $setOnInsert: {
              organization: 50,
              registration: 50,
              chairId: null,
              viceChairId: null,
              treasurerId: null,
              treasury: 0,
              stateTaxRate: 0,
              politicalStrength: 0,
              hasPresence: true,
              consecutiveLosses: 0,
              createdAt: now,
            },
          },
          { upsert: true }
        );
      }
    }
    if (!countryHasFeature("ruAdmin", countryId)) {
      const totalSeats = regions.reduce((n, region) => n + region.houseDistricts, 0);
      const formation: Omit<GovernmentFormation, "createdAt" | "updatedAt"> = {
        _id: countryId,
        countryId,
        cycle: 1,
        status: "pending",
        formationType: null,
        lostMajority: false,
        pmCharacterId: null,
        pmNppId: null,
        pmName: null,
        governingPartyId: null,
        coalitionId: null,
        coalitionPartyIds: null,
        totalSeatsSupporting: 0,
        majorityThreshold: Math.floor(totalSeats / 2) + 1,
        seatsByParty: {},
        totalSeats,
        activeVoteId: null,
        formedAt: null,
        formedTurn: null,
        collapsedAt: null,
      };
      await governmentFormationsCollection(db).updateOne(
        { _id: countryId },
        { $set: { ...formation, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true }
      );
    }
    log(
      `[${countryId}] seeded ${regions.length} 2019 regions and ${partySeeds.length} democratic parties`
    );
  }
}
