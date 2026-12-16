import { ObjectId, type Db } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StateDemographicTurnout } from "@/lib/db/types/stateDemographicTurnout";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";

const CN_REGION_IDS = ["DB", "HB", "HD", "HZ", "HN", "XN", "XB"];

export async function seedCNRegions(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "CN" });
  }
  const { regionTableFor } = await import("@/lib/seeds/contract/regionTables");
  const { selectPresetBundle } = await import("@/lib/seeds/presetSelector");
  const bundle = selectPresetBundle(preset, regionTableFor("CN"), "regions:CN");
  const regionOps = bundle.map((region) => {
    const { _id, ...regionData } = region;
    return { updateOne: { filter: { _id }, update: { $set: regionData }, upsert: true } };
  });
  if (regionOps.length > 0) await statesCollection(db).bulkWrite(regionOps, { ordered: false });
  log(`Seeded ${bundle.length} CN regions (${preset})`);
}

export async function seedCNParties(db: Db, log: (msg: string) => void) {
  const { cnParties } = await import("@/lib/countries/cn/data/cnParties");
  const now = new Date();
  for (const party of cnParties as PartySeed[]) {
    const { seedOrder: _seedOrder, ...partyData } = party;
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
        tier: resolveSeedPartyTier(party, "2019-default"),
        transactionApprovalMode: partyData.transactionApprovalMode ?? "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty;
      await politicalPartiesCollection(db).insertOne(doc);
    }
  }
  log(`Seeded ${cnParties.length} CN parties`);
}

export async function seedCNDemographics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "CN" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "CN" });
  }

  const { cnRegionDemographics: cnRegionDemographicsStatic } =
    await import("@/lib/countries/cn/data/cnRegionDemographics");
  const is1991 = preset === "1991-default";
  const { applyEra1991DemographicAdjustments } = is1991
    ? await import("@/lib/seeds/reference/stateDemographics1991")
    : { applyEra1991DemographicAdjustments: <T>(x: T): T => x };

  let cnRegionDemographics: typeof cnRegionDemographicsStatic = cnRegionDemographicsStatic;
  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const { loadFullOverride } = await import("@/lib/seeds/loadEraPositionOverride");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model("CN", era);
  if (model) {
    const full = await loadFullOverride("CN", era);
    if (full) log(`[CN] Applying model override for era ${era}`);
    cnRegionDemographics = buildModelRegionDemographics(
      model,
      full?.positions ?? undefined,
      full ? { turnout: full.turnout } : undefined
    );
    log(
      `[CN] Using Layer-1-derived demographics (${cnRegionDemographics.length} regions, era ${era})`
    );
  }
  for (const raw of cnRegionDemographics) {
    const demo = is1991 ? applyEra1991DemographicAdjustments(raw, "CN") : raw;
    const { _id, groups: _groups, ...demoData } = demo;
    await stateDemographicsCollection(db).updateOne({ _id }, { $set: demoData }, { upsert: true });
  }

  const { cnDemographicTurnout } = await import("@/lib/countries/cn/data/cnDemographicTurnout");
  for (const turnout of cnDemographicTurnout) {
    const { _id, ...turnoutData } = turnout;
    await stateDemographicTurnoutCollection(db).updateOne(
      { _id },
      { $set: turnoutData },
      { upsert: true }
    );
  }

  log(
    `Seeded CN demographics (preset: ${preset}, ${cnRegionDemographics.length} regions, ${cnDemographicTurnout.length} turnout)`
  );
}

export async function seedCNStateMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await macroMetricsCollection<Document>(db).deleteMany({
      _id: { $in: CN_REGION_IDS } as never,
    });
  }
  const { cnStateMetrics } = await import("@/lib/countries/cn/data/cnStateMetrics");
  const { applyEra1991Adjustments } = await import("@/lib/countries/us/data/usStateMetrics1991");
  const { getRegionMetricPresets, applyMetricPresetToMetrics } =
    await import("@/lib/seeds/metricPresets");
  const { apply1991IncomeVintage } = await import("@/lib/seeds/reference/income1991");
  const transformed =
    preset === "1991-default"
      ? cnStateMetrics.map(applyEra1991Adjustments).map((m) => apply1991IncomeVintage("CN", m))
      : cnStateMetrics;
  // Overlay the per-region/era authored values for the new ROOT metrics (both eras authored).
  const bundle = transformed.map((metric) => {
    const overlay = getRegionMetricPresets("CN", String(metric._id), preset);
    return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
  });
  // SP5: split write - macro slice -> macroMetrics (all countries), political
  // remainder -> stateMetrics (non-playables). countryId stamped for routing.
  await writeSplitMetricsBulk(
    db,
    bundle.map((m) => ({ ...m, countryId: "CN" }) as StateMetrics)
  );
  // Provenance for medianIncome scoring: stamped after the write it describes.
  const { stampSeededIncomeVintage } = await import("@/lib/admin/seed/incomeStartVintage");
  await stampSeededIncomeVintage(db, "CN", preset);
  log(`Seeded ${bundle.length} CN state metrics (${preset})`);
}

export async function seedCNBaselines(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: { $in: CN_REGION_IDS } as never,
    });
  }
  const { cnStateBaselines } = await import("@/lib/countries/cn/data/cnStateBaselines");
  const { getRegionMetricPresets, applyMetricPresetToBaseline } =
    await import("@/lib/seeds/metricPresets");
  const is1991 = preset === "1991-default";
  const is1953 = preset === "1953-default";
  const is1979 = preset === "1979-default";
  const { applyEra1991BaselineAdjustments } = is1991
    ? await import("@/lib/countries/us/data/usStateBaselines1991")
    : { applyEra1991BaselineAdjustments: <T>(x: T): T => x };
  const { applyEra1953BaselineAdjustments } = is1953
    ? await import("@/lib/countries/us/data/usStateBaselines1953")
    : { applyEra1953BaselineAdjustments: <T>(x: T): T => x };
  const { applyEra1979BaselineAdjustments } = is1979
    ? await import("@/lib/countries/us/data/usStateBaselines1979")
    : { applyEra1979BaselineAdjustments: <T>(x: T): T => x };
  const { apply1991IncomeVintageBaseline } = await import("@/lib/seeds/reference/income1991");
  for (const raw of cnStateBaselines) {
    const adjusted = is1991
      ? apply1991IncomeVintageBaseline("CN", applyEra1991BaselineAdjustments(raw))
      : is1953
        ? applyEra1953BaselineAdjustments(raw)
        : is1979
          ? applyEra1979BaselineAdjustments(raw)
          : raw;
    // Align decay targets with the authored metric values (both eras).
    const overlay = getRegionMetricPresets("CN", String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(adjusted, overlay) : adjusted;
    const { _id, ...baselineData } = baseline;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }
  log(`Seeded ${cnStateBaselines.length} CN baselines (preset: ${preset})`);
}

export async function seedCNGovernmentFormation(db: Db, log: (msg: string) => void) {
  const { cnGovernmentFormation } = await import("@/lib/countries/cn/data/cnGovernmentFormation");
  const now = new Date();
  const { _id, ...formationData } = cnGovernmentFormation;
  await governmentFormationsCollection(db).updateOne(
    { _id },
    { $set: { ...formationData, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  log("Seeded CN government formation document");
}

export { seedCnStatePartyOrg } from "./seedCnStatePartyOrg";
