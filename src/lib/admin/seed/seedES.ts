import { ObjectId, type Db } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";

const ES_REGION_IDS = [
  "ES_MAD",
  "ES_CAT",
  "ES_AND",
  "ES_VAL",
  "ES_PVB",
  "ES_GAL",
  "ES_NOR",
  "ES_CEN",
];

export async function seedESRegions(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "ES" });
  }
  const { regionTableFor } = await import("@/lib/seeds/contract/regionTables");
  const { selectPresetBundle } = await import("@/lib/seeds/presetSelector");
  const bundle = selectPresetBundle(preset, regionTableFor("ES"), "regions:ES");
  const regionOps = bundle.map((region) => {
    const { _id, ...regionData } = region;
    return { updateOne: { filter: { _id }, update: { $set: regionData }, upsert: true } };
  });
  if (regionOps.length > 0) await statesCollection(db).bulkWrite(regionOps, { ordered: false });
  log(`Seeded ${bundle.length} ES regions (${preset})`);
}

export async function seedESParties(db: Db, log: (msg: string) => void, preset?: string) {
  const { esParties } = await import("@/lib/countries/es/data/esParties");
  const { selectPartyRosterForPreset, prunePresetMismatchedDefaultParties } =
    await import("@/lib/seeds/ensureDefaultParties");

  let activePreset = preset;
  if (!activePreset) {
    activePreset = await getGameStatePresetOrDefault(db);
  }

  await prunePresetMismatchedDefaultParties(db, esParties as PartySeed[], activePreset);

  const filtered = selectPartyRosterForPreset(esParties as PartySeed[], activePreset);
  const now = new Date();
  for (const party of filtered) {
    const { seedOrder: _seedOrder, validForPresets: _validForPresets, ...partyData } = party;
    void _seedOrder;
    void _validForPresets;
    const existing = await politicalPartiesCollection(db).findOne({
      name: party.name,
      countryId: party.countryId,
    });
    if (existing) {
      await politicalPartiesCollection(db).updateOne(
        { _id: existing._id },
        { $set: { ...partyData, updatedAt: now } }
      );
    } else {
      const sequentialId = await getNextSequentialId(db, "party", party.countryId);
      const doc: PoliticalParty = {
        _id: new ObjectId(),
        sequentialId,
        ...partyData,
        tier: resolveSeedPartyTier(party, activePreset),
        transactionApprovalMode: partyData.transactionApprovalMode ?? "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty;
      await politicalPartiesCollection(db).insertOne(doc);
    }
  }
  log(`Seeded ${filtered.length} ES parties (preset: ${activePreset})`);
}

export async function seedESDemographics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "ES" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "ES" });
  }
  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model("ES", era);
  if (!model) {
    log("[ES] no Layer-1 model — skipping demographics");
    return;
  }
  const regionDemographics = buildModelRegionDemographics(model);
  for (const raw of regionDemographics) {
    const { _id, groups: _groups, ...demoData } = raw;
    await stateDemographicsCollection(db).updateOne({ _id }, { $set: demoData }, { upsert: true });
  }
  log(`[ES] Seeded ${regionDemographics.length} region demographics (era ${era})`);
}

export async function seedESStateMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await macroMetricsCollection<Document>(db).deleteMany({ _id: { $in: ES_REGION_IDS } as never });
  }
  const { esStateMetrics } = await import("@/lib/countries/es/data/esStateMetrics");
  const { getRegionMetricPresets, applyMetricPresetToMetrics } =
    await import("@/lib/seeds/metricPresets");
  // Base bundle is ~1979; 1953 overlay is the only registered ES preset (2019 no-op).
  // 1991 has no income overlay, so the ~1979 base income is replaced with its
  // 1991 vintage in the same legacy currency as the 1991 GDP.
  const vintage1991 =
    preset === "1991-default"
      ? (await import("@/lib/seeds/reference/income1991")).apply1991IncomeVintage
      : null;
  const base = vintage1991 ? esStateMetrics.map((m) => vintage1991("ES", m)) : esStateMetrics;
  const bundle = base.map((metric) => {
    const overlay = getRegionMetricPresets("ES", String(metric._id), preset);
    return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
  });
  // SP5: split write — macro slice -> macroMetrics (all countries), political
  // remainder -> stateMetrics (non-playables). countryId stamped for routing.
  await writeSplitMetricsBulk(
    db,
    bundle.map((m) => ({ ...m, countryId: "ES" }) as StateMetrics)
  );
  // Provenance for medianIncome scoring: stamped after the write it describes.
  const { stampSeededIncomeVintage } = await import("@/lib/admin/seed/incomeStartVintage");
  await stampSeededIncomeVintage(db, "ES", preset);
  log(`Seeded ${bundle.length} ES state metrics (${preset})`);
}

export async function seedESBaselines(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: { $in: ES_REGION_IDS } as never,
    });
  }
  const { esStateBaselines } = await import("@/lib/seeds/es/esStateBaselines");
  const { getRegionMetricPresets, applyMetricPresetToBaseline } =
    await import("@/lib/seeds/metricPresets");
  const is1953 = preset === "1953-default";
  const is1979 = preset === "1979-default";
  const { applyEra1953BaselineAdjustments } = is1953
    ? await import("@/lib/countries/us/data/usStateBaselines1953")
    : { applyEra1953BaselineAdjustments: <T>(x: T): T => x };
  const { applyEra1979BaselineAdjustments } = is1979
    ? await import("@/lib/countries/us/data/usStateBaselines1979")
    : { applyEra1979BaselineAdjustments: <T>(x: T): T => x };
  const vintage1991Baseline =
    preset === "1991-default"
      ? (await import("@/lib/seeds/reference/income1991")).apply1991IncomeVintageBaseline
      : null;
  for (const raw of esStateBaselines) {
    const adjusted = is1953
      ? applyEra1953BaselineAdjustments(raw)
      : is1979
        ? applyEra1979BaselineAdjustments(raw)
        : vintage1991Baseline
          ? vintage1991Baseline("ES", raw)
          : raw;
    // Align decay targets with the authored metric overlay (1953); no-op otherwise.
    const overlay = getRegionMetricPresets("ES", String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(adjusted, overlay) : adjusted;
    const { _id, ...baselineData } = baseline;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }
  log(`Seeded ${esStateBaselines.length} ES baselines (preset: ${preset})`);
}
