import { ObjectId, type Db } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import { StateDemographics } from "@/lib/db/types/demographics";
import { PoliticalParty } from "@/lib/db/types/party";
import { State } from "@/lib/db/types/state";
import { StateDemographicTurnout } from "@/lib/db/types/stateDemographicTurnout";
import { StateMetrics } from "@/lib/db/types/stateMetrics";
import { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { getGameStatePresetOrDefault, DEFAULT_SEED_PRESET } from "@/lib/db/collections/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";

const IE_REGION_IDS = ["DUB", "KIL", "MID", "WEX", "LIM", "COR", "GAL", "DON"];

export async function seedIERegions(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "IE" });
  }
  const { regionTableFor } = await import("@/lib/seeds/contract/regionTables");
  const { selectPresetBundle } = await import("@/lib/seeds/presetSelector");
  const bundle = selectPresetBundle(preset, regionTableFor("IE"), "regions:IE");
  const regionOps = bundle.map((region) => {
    const { _id, ...regionData } = region;
    return { updateOne: { filter: { _id }, update: { $set: regionData }, upsert: true } };
  });
  if (regionOps.length > 0) await statesCollection(db).bulkWrite(regionOps, { ordered: false });
  log(`Seeded ${bundle.length} IE regions (${preset})`);
}

export async function seedIEParties(db: Db, log: (msg: string) => void, preset?: string) {
  const { isPartyValidForPreset, prunePresetMismatchedDefaultParties } =
    await import("@/lib/seeds/ensureDefaultParties");
  const { ieParties } = await import("@/lib/seeds/ie/ieParties");

  let activePreset = preset;
  if (!activePreset) {
    const gameState = await gameStateCollection<{ preset?: string }>(db).findOne({
      _id: "current" as unknown as undefined,
    });
    activePreset = gameState?.preset ?? DEFAULT_SEED_PRESET;
  }

  // Prune BEFORE filtering. Filtering alone stops the wrong parties being
  // written but leaves the previous preset's behind, so a downgrade strands
  // them (see partySeederPresetHygiene.test.ts).
  await prunePresetMismatchedDefaultParties(db, ieParties as PartySeed[], activePreset!);

  const filtered = (ieParties as PartySeed[]).filter((seed) =>
    isPartyValidForPreset(seed, activePreset!)
  );

  const now = new Date();
  for (const party of filtered) {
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
        tier: resolveSeedPartyTier(party, activePreset),
        transactionApprovalMode: partyData.transactionApprovalMode ?? "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty;
      await politicalPartiesCollection(db).insertOne(doc);
    }
  }
  log(`Seeded ${filtered.length}/${ieParties.length} IE parties for preset ${activePreset}`);
}

export async function seedIEDemographics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "IE" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "IE" });
  }

  const { ieRegionDemographics: ieRegionDemographicsStatic } =
    await import("@/lib/countries/ie/data/ieRegionDemographics");
  const is1991 = preset === "1991-default";
  const { applyEra1991DemographicAdjustments } = is1991
    ? await import("@/lib/seeds/reference/stateDemographics1991")
    : { applyEra1991DemographicAdjustments: <T>(x: T): T => x };

  let ieRegionDemographics: typeof ieRegionDemographicsStatic = ieRegionDemographicsStatic;
  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const { loadFullOverride } = await import("@/lib/seeds/loadEraPositionOverride");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model("IE", era);
  if (model) {
    const full = await loadFullOverride("IE", era);
    if (full) log(`[IE] Applying model override for era ${era}`);
    ieRegionDemographics = buildModelRegionDemographics(
      model,
      full?.positions ?? undefined,
      full ? { turnout: full.turnout } : undefined
    );
    log(
      `[IE] Using Layer-1-derived demographics (${ieRegionDemographics.length} regions, era ${era})`
    );
  }
  for (const raw of ieRegionDemographics) {
    const demo = is1991 ? applyEra1991DemographicAdjustments(raw, "IE") : raw;
    const { _id, groups: _groups, ...demoData } = demo;
    await stateDemographicsCollection(db).updateOne({ _id }, { $set: demoData }, { upsert: true });
  }

  const { ieDemographicTurnout } = await import("@/lib/countries/ie/data/ieDemographicTurnout");
  for (const turnout of ieDemographicTurnout) {
    const { _id, ...turnoutData } = turnout;
    await stateDemographicTurnoutCollection(db).updateOne(
      { _id },
      { $set: turnoutData },
      { upsert: true }
    );
  }

  log(
    `Seeded IE demographics (preset: ${preset}, ${ieRegionDemographics.length} regions, ${ieDemographicTurnout.length} turnout)`
  );
}

export async function seedIEStateMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await macroMetricsCollection<Document>(db).deleteMany({
      _id: { $in: IE_REGION_IDS } as never,
    });
  }
  const { ieStateMetrics } = await import("@/lib/seeds/ie/ieStateMetrics");
  const { applyEra1991Adjustments } = await import("@/lib/seeds/reference/stateMetrics1991");
  const { getRegionMetricPresets, applyMetricPresetToMetrics } =
    await import("@/lib/seeds/metricPresets");
  const transformed =
    preset === "1991-default" ? ieStateMetrics.map(applyEra1991Adjustments) : ieStateMetrics;
  // Overlay the per-region/era authored values for the new ROOT metrics. Runs AFTER
  // applyEra1991Adjustments so an authored era value is the final word (e.g. IE-1991
  // debtToGdp ~95% replaces the blanket ×0.5 floor). Unauthored metrics keep their
  // uniformMetricDefault. For 2019 this is a no-op (presets derive from the seed).
  const bundle = transformed.map((metric) => {
    const overlay = getRegionMetricPresets("IE", String(metric._id), preset);
    return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
  });
  // SP5: split write — macro slice -> macroMetrics (all countries), political
  // remainder -> stateMetrics (non-playables). countryId stamped for routing.
  await writeSplitMetricsBulk(
    db,
    bundle.map((m) => ({ ...m, countryId: "IE" }) as StateMetrics)
  );
  log(`Seeded ${bundle.length} IE state metrics (${preset})`);
}

export async function seedIEBaselines(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string
) {
  if (reset) {
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: { $in: IE_REGION_IDS } as never,
    });
  }
  const { ieStateBaselines } = await import("@/lib/countries/ie/data/ieStateBaselines");
  const { getRegionMetricPresets, applyMetricPresetToBaseline } =
    await import("@/lib/seeds/metricPresets");
  const is1991 = preset === "1991-default";
  const is1953 = preset === "1953-default";
  const is1979 = preset === "1979-default";
  const { applyEra1991BaselineAdjustments } = is1991
    ? await import("@/lib/seeds/reference/stateBaselines1991")
    : { applyEra1991BaselineAdjustments: <T>(x: T): T => x };
  const { applyEra1953BaselineAdjustments } = is1953
    ? await import("@/lib/seeds/reference/stateBaselines1953")
    : { applyEra1953BaselineAdjustments: <T>(x: T): T => x };
  const { applyEra1979BaselineAdjustments } = is1979
    ? await import("@/lib/seeds/reference/stateBaselines1979")
    : { applyEra1979BaselineAdjustments: <T>(x: T): T => x };
  for (const raw of ieStateBaselines) {
    const adjusted = is1991
      ? applyEra1991BaselineAdjustments(raw)
      : is1953
        ? applyEra1953BaselineAdjustments(raw)
        : is1979
          ? applyEra1979BaselineAdjustments(raw)
          : raw;
    // Overlay the authored metric presets onto the decay targets so a 1991 world doesn't
    // decay back toward 2019-shaped baselines for the new ROOT metrics (rdIntensity,
    // energyTransitionProgress, debtToGdp, …). No-op for 2019 (baselines derive from the seed).
    const overlay = getRegionMetricPresets("IE", String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(adjusted, overlay) : adjusted;
    const { _id, ...baselineData } = baseline;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }
  log(`Seeded ${ieStateBaselines.length} IE baselines (preset: ${preset})`);
}

export async function seedIEGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset: string
) {
  const { ieGovernmentFormation } = await import("@/lib/countries/ie/data/ieGovernmentFormation");
  const now = new Date();
  const { _id, ...formationData } = ieGovernmentFormation;
  // 1953 Dáil Éireann had 147 seats (13th Dáil). Majority: 74.
  const eraOverride = preset === "1953-default" ? { totalSeats: 147, majorityThreshold: 74 } : {};
  await governmentFormationsCollection(db).updateOne(
    { _id },
    { $set: { ...formationData, ...eraOverride, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  log("Seeded IE government formation document");
}

/**
 * Seed IE statePartyOrg rows derived from per-preset regional vote-share
 * estimates. Mirrors the JP/DE/CN pattern. Reset clears existing IE rows.
 */
export async function seedIEStatePartyOrg(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset?: string
) {
  if (reset) {
    await statePartyOrgCollection<Document>(db).deleteMany({ countryId: "IE" });
  }

  let activePreset = preset;
  if (!activePreset) {
    activePreset = await getGameStatePresetOrDefault(db);
  }

  const { calculateIEStatePartyOrgs } =
    await import("@/lib/countries/ie/data/ieStatePartyOrgCalculations");
  const orgs = await calculateIEStatePartyOrgs(db, activePreset);
  const now = new Date();
  for (const org of orgs) {
    const { _id, ...orgData } = org;
    await statePartyOrgCollection(db).updateOne(
      { _id },
      { $set: { ...orgData, updatedAt: now } },
      { upsert: true }
    );
  }
  log(`Seeded ${orgs.length} IE state party org records (preset: ${activePreset})`);
}

/**
 * Non-destructive variant of `seedIEStatePartyOrg`: inserts polling-derived
 * rows for (region, party) pairs that don't already exist (e.g. 1991-only
 * parties when switching presets). Player-modified org values on existing
 * rows are preserved — never overwrites a row that's there.
 */
export async function ensureMissingIEStatePartyOrgRows(
  db: Db,
  log: (msg: string) => void,
  preset?: string
): Promise<void> {
  let activePreset = preset;
  if (!activePreset) {
    activePreset = await getGameStatePresetOrDefault(db);
  }

  const { calculateIEStatePartyOrgs } =
    await import("@/lib/countries/ie/data/ieStatePartyOrgCalculations");
  const now = new Date();
  const orgs = await calculateIEStatePartyOrgs(db, activePreset);

  const ids = orgs.map((o) => o._id);
  const existing = await statePartyOrgCollection(db)
    /* eslint-disable @typescript-eslint/no-explicit-any */
    .find({ _id: { $in: ids as any } } as any)
    /* eslint-enable @typescript-eslint/no-explicit-any */
    .project<{ _id: string }>({ _id: 1 })
    .toArray();
  const existingIds = new Set(existing.map((r) => String(r._id)));
  const missing = orgs.filter((o) => !existingIds.has(o._id));
  if (missing.length > 0) {
    for (const org of missing) {
      const { _id, ...orgData } = org;
      await statePartyOrgCollection(db).updateOne(
        { _id },
        { $set: { ...orgData, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true }
      );
    }
    log(`Inserted ${missing.length} missing IE state party org row(s) (preset: ${activePreset})`);
  }
}
