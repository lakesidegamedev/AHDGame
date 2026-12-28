import { ObjectId, type Db } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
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
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";

const SE_REGION_IDS = [
  "SE_STH",
  "SE_GOT",
  "SE_SKA",
  "SE_EAS",
  "SE_SML",
  "SE_VML",
  "SE_NOR",
  "SE_UPP",
];

export async function seedSERegions(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "SE" });
  }
  const { regionTableFor } = await import("@/lib/seeds/contract/regionTables");
  const { selectPresetBundle } = await import("@/lib/seeds/presetSelector");
  const bundle = selectPresetBundle(preset, regionTableFor("SE"), "regions:SE");
  const regionOps = bundle.map((region) => {
    const { _id, ...regionData } = region;
    return { updateOne: { filter: { _id }, update: { $set: regionData }, upsert: true } };
  });
  if (regionOps.length > 0) await statesCollection(db).bulkWrite(regionOps, { ordered: false });
  log(`Seeded ${bundle.length} SE regions (${preset})`);
}

export async function seedSEParties(db: Db, log: (msg: string) => void, preset?: string) {
  const { seParties } = await import("@/lib/countries/se/data/seParties");
  const { selectPartyRosterForPreset, prunePresetMismatchedDefaultParties } =
    await import("@/lib/seeds/ensureDefaultParties");

  let activePreset = preset;
  if (!activePreset) {
    activePreset = await getGameStatePresetOrDefault(db);
  }

  await prunePresetMismatchedDefaultParties(db, seParties as PartySeed[], activePreset);

  const filtered = selectPartyRosterForPreset(seParties as PartySeed[], activePreset);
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
  log(`Seeded ${filtered.length} SE parties (preset: ${activePreset})`);
}

export async function seedSEDemographics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "SE" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "SE" });
  }
  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model("SE", era);
  if (!model) {
    log("[SE] no Layer-1 model — skipping demographics");
    return;
  }
  const regionDemographics = buildModelRegionDemographics(model);
  for (const raw of regionDemographics) {
    const { _id, groups: _groups, ...demoData } = raw;
    await stateDemographicsCollection(db).updateOne({ _id }, { $set: demoData }, { upsert: true });
  }
  log(`[SE] Seeded ${regionDemographics.length} region demographics (era ${era})`);
}

export async function seedSEStateMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await macroMetricsCollection<Document>(db).deleteMany({ _id: { $in: SE_REGION_IDS } as never });
  }
  const { seStateMetrics } = await import("@/lib/countries/se/data/seStateMetrics");
  const { seStateMetrics2027 } = await import("@/lib/countries/se/data/seStateMetrics2027");
  const { getRegionMetricPresets, applyMetricPresetToMetrics } =
    await import("@/lib/seeds/metricPresets");
  // 1991 has no income overlay, so the ~1979 base income is replaced
  // with its 1991 vintage in the same legacy currency as the 1991 GDP.
  const vintage1991 =
    preset === "1991-default"
      ? (await import("@/lib/seeds/reference/income1991")).apply1991IncomeVintage
      : null;
  const sourceMetrics = preset === "2027-default" ? seStateMetrics2027 : seStateMetrics;
  const base = vintage1991 ? sourceMetrics.map((m) => vintage1991("SE", m)) : sourceMetrics;
  const bundle = base.map((metric) => {
    const overlay = getRegionMetricPresets("SE", String(metric._id), preset);
    return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
  });
  // SP5: split write — macro slice -> macroMetrics (all countries), political
  // remainder -> stateMetrics (non-playables). countryId stamped for routing.
  await writeSplitMetricsBulk(
    db,
    bundle.map((m) => ({ ...m, countryId: "SE" }) as StateMetrics)
  );
  // Provenance for medianIncome scoring: stamped after the write it describes.
  const { stampSeededIncomeVintage } = await import("@/lib/admin/seed/incomeStartVintage");
  await stampSeededIncomeVintage(db, "SE", preset);
  log(`Seeded ${bundle.length} SE state metrics (${preset})`);
}

export async function seedSEBaselines(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: { $in: SE_REGION_IDS } as never,
    });
  }
  const { seStateBaselines } = await import("@/lib/seeds/se/seStateBaselines");
  const { seStateBaselines2027 } = await import("@/lib/countries/se/data/seStateBaselines2027");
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
  const sourceBaselines = preset === "2027-default" ? seStateBaselines2027 : seStateBaselines;
  for (const raw of sourceBaselines) {
    const adjusted = is1953
      ? applyEra1953BaselineAdjustments(raw)
      : is1979
        ? applyEra1979BaselineAdjustments(raw)
        : vintage1991Baseline
          ? vintage1991Baseline("SE", raw)
          : raw;
    // Align decay targets with the authored metric overlay (1953); no-op otherwise.
    const overlay = getRegionMetricPresets("SE", String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(adjusted, overlay) : adjusted;
    const { _id, ...baselineData } = baseline;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }
  log(`Seeded ${sourceBaselines.length} SE baselines (preset: ${preset})`);
}

export async function seedSEGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset?: string
) {
  if (preset !== "2027-default") return;
  const { buildSeGovernmentFormation } =
    await import("@/lib/countries/se/data/seGovernmentFormation");
  const now = new Date();
  const doc = await buildSeGovernmentFormation(db, now);
  const { _id, ...formationData } = doc;
  await governmentFormationsCollection(db).updateOne(
    { _id },
    { $set: { ...formationData, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  log(`Seeded SE government formation (${doc.status})`);
}
