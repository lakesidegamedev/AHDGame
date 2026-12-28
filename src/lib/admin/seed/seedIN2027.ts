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
import { inRegions2027 } from "@/lib/countries/in/data/inRegions2027";
import { IN_LOK_SABHA_2027 } from "@/lib/countries/in/data/historicalSeats2027";
import { buildOpeningOrgByPartyKey, openingOrgForParty } from "./openingOrgFromSeats";
import { inParties } from "@/lib/countries/in/data/inParties";
import { inStateMetrics2027 } from "@/lib/countries/in/data/inStateMetrics2027";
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
 * Seeds India's 2027-default political, demographic, and regional-metric
 * substrate. Strictly gated to `2027-default` (IN is `absent` in pre-2027 eras).
 */
export async function seedIN2027(
  db: Db,
  reset: boolean,
  log: (message: string) => void,
  preset: string
): Promise<void> {
  if (preset !== "2027-default") return;
  const regionIds = inRegions2027.map((r) => String(r._id));

  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "IN" });
    await statePartyOrgCollection<Document>(db).deleteMany({ countryId: "IN" });
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "IN" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "IN" });
    await macroMetricsCollection<Document>(db).deleteMany({ countryId: "IN" });
    await stateBaselinesCollection<Document>(db).deleteMany({ _id: { $in: regionIds } as never });
  }

  const ops = inRegions2027.map(({ _id, ...data }) => ({
    updateOne: { filter: { _id }, update: { $set: data }, upsert: true },
  }));
  await statesCollection(db).bulkWrite(ops, { ordered: false });

  await prunePresetMismatchedDefaultParties(db, inParties, preset);
  const seeds = selectPartyRosterForPreset(inParties, preset);
  const now = new Date();
  for (const seed of seeds) {
    const { seedOrder: _order, validForPresets: _presets, ...data } = seed;
    void _order;
    void _presets;
    const collection = politicalPartiesCollection(db);
    const existing = await collection.findOne({ name: seed.name, countryId: "IN" });
    if (existing) {
      await collection.updateOne({ _id: existing._id }, { $set: { ...data, updatedAt: now } });
    } else {
      await collection.insertOne({
        _id: new ObjectId(),
        sequentialId: await getNextSequentialId(db, "party", "IN"),
        ...data,
        tier: resolveSeedPartyTier(seed, preset),
        transactionApprovalMode: "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty);
    }
  }

  const parties = await politicalPartiesCollection(db)
    .find({ countryId: "IN", isDefault: true })
    .toArray();
  const openingOrg = buildOpeningOrgByPartyKey(IN_LOK_SABHA_2027, "in");
  for (const region of inRegions2027) {
    for (const party of parties) {
      const partyId = String(party.sequentialId);
      const _id = `${String(region._id)}_${partyId}`;
      const org = openingOrgForParty(openingOrg, party.abbreviation);
      const data: Omit<StatePartyOrg, "_id" | "createdAt" | "updatedAt"> = {
        countryId: "IN",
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
  const model = getCountryLayer1Model("IN", era);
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
    inStateMetrics2027.map((m) => ({ ...m, countryId: "IN" }) as StateMetrics)
  );
  const baselines = metricsToBaselines(inStateMetrics2027);
  for (const raw of baselines) {
    const { _id, ...baselineData } = raw;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }

  log(
    `Seeded IN 2027 substrate: ${inRegions2027.length} regions, ${seeds.length} parties, ${parties.length * inRegions2027.length} orgs`
  );
}

export async function seedINGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset?: string
): Promise<void> {
  if (preset !== "2027-default") return;
  const { buildInGovernmentFormation } =
    await import("@/lib/countries/in/data/inGovernmentFormation");
  const now = new Date();
  const doc = await buildInGovernmentFormation(db, now);
  const { _id, ...formationData } = doc;
  await governmentFormationsCollection(db).updateOne(
    { _id },
    { $set: { ...formationData, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );
  log(`Seeded IN government formation (${doc.status})`);
}
