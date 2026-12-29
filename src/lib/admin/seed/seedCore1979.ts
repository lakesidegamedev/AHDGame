import { ObjectId, type Db, type Document } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { State } from "@/lib/db/types/state";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import {
  selectPartyRosterForPreset,
  prunePresetMismatchedDefaultParties,
} from "@/lib/seeds/ensureDefaultParties";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { getCountryConfig } from "@/lib/constants/countries";
import { metricsToBaselines } from "./seedModernTransitionCountries";
import { seedCountryBudgets } from "./seedCountryBudgets";
import { inRegions1979 } from "@/lib/countries/in/data/inRegions1979";
import { auRegions1979 } from "@/lib/countries/au/data/auRegions1979";
import { krRegions1979 } from "@/lib/countries/kr/data/krRegions1979";
import { twRegions1979 } from "@/lib/countries/tw/data/twRegions1979";
import { saRegions1979 } from "@/lib/countries/sa/data/saRegions1979";
import { irRegions1979 } from "@/lib/countries/ir/data/irRegions1979";
import { mxRegions1979 } from "@/lib/countries/mx/data/mxRegions1979";
import { zaRegions1979 } from "@/lib/countries/za/data/zaRegions1979";
import { inParties } from "@/lib/countries/in/data/inParties";
import { auParties } from "@/lib/countries/au/data/auParties";
import { krParties } from "@/lib/countries/kr/data/krParties";
import { twParties } from "@/lib/countries/tw/data/twParties";
import { saParties } from "@/lib/countries/sa/data/saParties";
import { irParties } from "@/lib/countries/ir/data/irParties";
import { mxParties } from "@/lib/countries/mx/data/mxParties";
import { zaParties } from "@/lib/countries/za/data/zaParties";
import { inStateMetrics1979 } from "@/lib/countries/in/data/inStateMetrics1979";
import { auStateMetrics1979 } from "@/lib/countries/au/data/auStateMetrics1979";
import { krStateMetrics1979 } from "@/lib/countries/kr/data/krStateMetrics1979";
import { twStateMetrics1979 } from "@/lib/countries/tw/data/twStateMetrics1979";
import { saStateMetrics1979 } from "@/lib/countries/sa/data/saStateMetrics1979";
import { irStateMetrics1979 } from "@/lib/countries/ir/data/irStateMetrics1979";
import { mxStateMetrics1979 } from "@/lib/countries/mx/data/mxStateMetrics1979";
import { zaStateMetrics1979 } from "@/lib/countries/za/data/zaStateMetrics1979";
import {
  CORE_1979_SUBSTRATE_COUNTRIES,
  type Core1979SubstrateCountryId,
} from "@/lib/seeds/contract/substrateCoverage1979";

interface Core1979Definition {
  countryId: Core1979SubstrateCountryId;
  regions: State[];
  parties: PartySeed[];
  metrics: StateMetrics[];
}

const CORE_1979_DEFINITIONS: Record<Core1979SubstrateCountryId, Core1979Definition> = {
  IN: { countryId: "IN", regions: inRegions1979, parties: inParties, metrics: inStateMetrics1979 },
  AU: { countryId: "AU", regions: auRegions1979, parties: auParties, metrics: auStateMetrics1979 },
  KR: { countryId: "KR", regions: krRegions1979, parties: krParties, metrics: krStateMetrics1979 },
  TW: { countryId: "TW", regions: twRegions1979, parties: twParties, metrics: twStateMetrics1979 },
  SA: { countryId: "SA", regions: saRegions1979, parties: saParties, metrics: saStateMetrics1979 },
  IR: { countryId: "IR", regions: irRegions1979, parties: irParties, metrics: irStateMetrics1979 },
  MX: { countryId: "MX", regions: mxRegions1979, parties: mxParties, metrics: mxStateMetrics1979 },
  ZA: { countryId: "ZA", regions: zaRegions1979, parties: zaParties, metrics: zaStateMetrics1979 },
};

export const CORE_1979_COUNTRIES: readonly Core1979Definition[] = CORE_1979_SUBSTRATE_COUNTRIES.map(
  (countryId) => CORE_1979_DEFINITIONS[countryId]
);

export async function seedCore1979Substrate(
  db: Db,
  reset: boolean,
  log: (message: string) => void,
  preset: string
): Promise<void> {
  if (preset !== "1979-default") return;

  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const era = strictEraForPreset(preset);

  for (const def of CORE_1979_COUNTRIES) {
    const countryId = def.countryId;
    const regionIds = def.regions.map((region) => String(region._id));
    if (reset) {
      await statesCollection<Document>(db).deleteMany({ countryId });
      await statePartyOrgCollection<Document>(db).deleteMany({ countryId });
      await stateDemographicsCollection<Document>(db).deleteMany({ countryId });
      await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId });
      await macroMetricsCollection<Document>(db).deleteMany({ countryId });
      await stateBaselinesCollection<Document>(db).deleteMany({
        _id: { $in: regionIds } as never,
      });
    }

    await statesCollection(db).bulkWrite(
      def.regions.map(({ _id, ...region }) => ({
        updateOne: { filter: { _id }, update: { $set: region }, upsert: true },
      })),
      { ordered: false }
    );

    await prunePresetMismatchedDefaultParties(db, def.parties, preset);
    const seeds = selectPartyRosterForPreset(def.parties, preset);
    const now = new Date();
    for (const seed of seeds) {
      const { seedOrder: _seedOrder, validForPresets: _validForPresets, ...partyData } = seed;
      void _seedOrder;
      void _validForPresets;
      const collection = politicalPartiesCollection(db);
      const existing = await collection.findOne({ name: seed.name, countryId });
      if (existing) {
        await collection.updateOne(
          { _id: existing._id },
          { $set: { ...partyData, updatedAt: now } }
        );
      } else {
        await collection.insertOne({
          _id: new ObjectId(),
          sequentialId: await getNextSequentialId(db, "party", countryId),
          ...partyData,
          tier: resolveSeedPartyTier(seed, preset),
          transactionApprovalMode: "double",
          createdAt: now,
          updatedAt: now,
        } as PoliticalParty);
      }
    }

    const parties = await politicalPartiesCollection(db)
      .find({ countryId, isDefault: true })
      .toArray();
    for (const region of def.regions) {
      for (const party of parties) {
        const partyId = String(party.sequentialId);
        const _id = `${String(region._id)}_${partyId}`;
        const data: Omit<StatePartyOrg, "_id" | "createdAt" | "updatedAt"> = {
          countryId,
          stateId: String(region._id),
          partyId,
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
        };
        await statePartyOrgCollection(db).updateOne(
          { _id },
          { $set: { ...data, updatedAt: now }, $setOnInsert: { createdAt: now } },
          { upsert: true }
        );
      }
    }

    const model = getCountryLayer1Model(countryId, era);
    if (!model) throw new Error(`Missing 1979 Layer-1 demographic model for ${countryId}`);
    for (const raw of buildModelRegionDemographics(model)) {
      const { _id, groups: _groups, ...demoData } = raw;
      await stateDemographicsCollection(db).updateOne(
        { _id },
        { $set: demoData },
        { upsert: true }
      );
    }

    await writeSplitMetricsBulk(
      db,
      def.metrics.map((metric) => ({ ...metric, countryId }) as StateMetrics)
    );
    for (const raw of metricsToBaselines(def.metrics)) {
      const { _id, ...baselineData } = raw;
      await stateBaselinesCollection(db).updateOne(
        { _id },
        { $set: baselineData },
        { upsert: true }
      );
    }

    log(
      `Seeded ${countryId} 1979 substrate: ${def.regions.length} regions, ${seeds.length} parties, ` +
        `${parties.length * def.regions.length} party orgs, demographics, metrics and baselines`
    );
  }
}

export async function seedCore1979Budgets(
  db: Db,
  reset: boolean,
  log: (message: string) => void,
  preset: string
): Promise<void> {
  if (preset !== "1979-default") return;
  for (const def of CORE_1979_COUNTRIES) {
    await seedCountryBudgets(db, reset, log, preset, {
      countryId: def.countryId,
      fiscalYearFallback: 1979,
      skipWithoutNationalBudget: true,
    });
  }
}

export async function seedCore1979GovernmentFormations(
  db: Db,
  log: (message: string) => void,
  preset?: string
): Promise<void> {
  if (preset !== "1979-default") return;
  const now = new Date();
  for (const def of CORE_1979_COUNTRIES) {
    const config = getCountryConfig(def.countryId, preset);
    const regionSeatTotal = def.regions.reduce(
      (sum, region) => sum + (region.houseDistricts ?? 0),
      0
    );
    const totalSeats =
      regionSeatTotal > 0 ? regionSeatTotal : (config.legislature.lowerChamber?.seats ?? 0);
    const majorityThreshold = Math.floor(totalSeats / 2) + 1;
    const { _id, ...formation } = {
      _id: def.countryId,
      countryId: def.countryId,
      cycle: 1,
      status: "pending" as const,
      formationType: null,
      lostMajority: false,
      pmCharacterId: null,
      pmNppId: null,
      pmName: null,
      presidentCharacterId: null,
      presidentNppId: null,
      presidentName: null,
      governingPartyId: null,
      coalitionId: null,
      coalitionPartyIds: null,
      totalSeatsSupporting: 0,
      majorityThreshold,
      seatsByParty: {},
      totalSeats,
      activeVoteId: null,
      formedAt: null,
      formedTurn: null,
      collapsedAt: null,
      hosCharacterId: null,
      hosNppId: null,
      hosName: null,
    };
    await governmentFormationsCollection(db).updateOne(
      { _id },
      { $set: { ...formation, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
  }
  log("Seeded 1979 core government formation rows");
}
