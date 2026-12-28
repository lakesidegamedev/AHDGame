import { ObjectId, type Db, type Document } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import {
  selectPartyRosterForPreset,
  prunePresetMismatchedDefaultParties,
} from "@/lib/seeds/ensureDefaultParties";
import { twRegions2027 } from "@/lib/countries/tw/data/twRegions2027";
import { TW_LEGISLATIVE_YUAN_2027 } from "@/lib/countries/tw/data/historicalSeats2027";
import { buildOpeningOrgByPartyKey, openingOrgForParty } from "./openingOrgFromSeats";
import { twParties } from "@/lib/countries/tw/data/twParties";
import { twStateMetrics2027 } from "@/lib/countries/tw/data/twStateMetrics2027";
import { metricsToBaselines } from "./seedModernTransitionCountries";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";

/**
 * Seeds Taiwan's 2027-default political, demographic, and regional-metric
 * substrate. Strictly gated to `2027-default` (TW is `absent` in pre-2027 eras).
 */
export async function seedTW2027(
  db: Db,
  reset: boolean,
  log: (message: string) => void,
  preset: string
): Promise<void> {
  if (preset !== "2027-default") return;
  const regionIds = twRegions2027.map((r) => String(r._id));

  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "TW" });
    await statePartyOrgCollection<Document>(db).deleteMany({ countryId: "TW" });
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "TW" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "TW" });
    await macroMetricsCollection<Document>(db).deleteMany({ countryId: "TW" });
    await stateBaselinesCollection<Document>(db).deleteMany({ _id: { $in: regionIds } as never });
  }

  const ops = twRegions2027.map(({ _id, ...data }) => ({
    updateOne: { filter: { _id }, update: { $set: data }, upsert: true },
  }));
  await statesCollection(db).bulkWrite(ops, { ordered: false });

  await prunePresetMismatchedDefaultParties(db, twParties, preset);
  const seeds = selectPartyRosterForPreset(twParties, preset);
  const now = new Date();
  for (const seed of seeds) {
    const { seedOrder: _order, validForPresets: _presets, ...data } = seed;
    void _order;
    void _presets;
    const collection = politicalPartiesCollection(db);
    const existing = await collection.findOne({ name: seed.name, countryId: "TW" });
    if (existing) {
      await collection.updateOne({ _id: existing._id }, { $set: { ...data, updatedAt: now } });
    } else {
      await collection.insertOne({
        _id: new ObjectId(),
        sequentialId: await getNextSequentialId(db, "party", "TW"),
        ...data,
        tier: resolveSeedPartyTier(seed, preset),
        transactionApprovalMode: "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty);
    }
  }

  const parties = await politicalPartiesCollection(db)
    .find({ countryId: "TW", isDefault: true })
    .toArray();
  const openingOrg = buildOpeningOrgByPartyKey(TW_LEGISLATIVE_YUAN_2027, "tw");
  for (const region of twRegions2027) {
    for (const party of parties) {
      const partyId = String(party.sequentialId);
      const _id = `${String(region._id)}_${partyId}`;
      const org = openingOrgForParty(openingOrg, party.abbreviation);
      const data: Omit<StatePartyOrg, "_id" | "createdAt" | "updatedAt"> = {
        countryId: "TW",
        stateId: String(region._id),
        partyId,
        organization: org,
        registration: org,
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

  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model("TW", era);
  if (model) {
    for (const raw of buildModelRegionDemographics(model)) {
      const { _id, groups: _groups, ...demoData } = raw;
      await stateDemographicsCollection(db).updateOne(
        { _id },
        { $set: demoData },
        { upsert: true }
      );
    }
  }

  await writeSplitMetricsBulk(
    db,
    twStateMetrics2027.map((m) => ({ ...m, countryId: "TW" }) as StateMetrics)
  );
  const baselines = metricsToBaselines(twStateMetrics2027);
  for (const raw of baselines) {
    const { _id, ...baselineData } = raw;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }

  log(
    `Seeded TW 2027 substrate: ${twRegions2027.length} regions, ${seeds.length} parties, ${parties.length * twRegions2027.length} orgs`
  );
}

export async function seedTWGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset?: string
): Promise<void> {
  if (preset !== "2027-default") return;
  const { buildTwGovernmentFormation } =
    await import("@/lib/countries/tw/data/twGovernmentFormation");
  const now = new Date();
  const doc = await buildTwGovernmentFormation(db, now);
  const { _id, ...formationData } = doc;
  await governmentFormationsCollection(db).updateOne(
    { _id },
    { $set: { ...formationData, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );
  log(`Seeded TW government formation (${doc.status})`);
}
