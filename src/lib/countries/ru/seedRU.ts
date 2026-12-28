import { ObjectId, type Db } from "mongodb";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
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

/**
 * Seeds USSR regions. The USSR (`SU`) exists in the 1953 and 1979 presets (it
 * dissolved in 1991); enablement is controlled per-preset via
 * `countryGameStates`. Regions have a dedicated 1953 bundle; metrics reuse the
 * ~1979-authored bundle with a 1953 metric-preset overlay (see
 * `ruMetricPresets1953.ts`). Full seed stack (census, demographics, CPSU
 * parties, metrics, baselines, party-org, budget) is added incrementally —
 * this is the regions step.
 */
export async function seedRURegions(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  includeRepublics = false
) {
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId: "RU" });
  }
  const { regionTableFor } = await import("@/lib/seeds/contract/regionTables");
  const { selectPresetBundle } = await import("@/lib/seeds/presetSelector");
  const bundle =
    includeRepublics && (preset === "1953-default" || preset === "1979-default")
      ? (await import("./data/coldWarRepublicStates")).buildColdWarUnionStates(preset)
      : selectPresetBundle(preset, regionTableFor("RU"), "regions:RU");
  const regionOps = bundle.map((region) => {
    const { _id, ...regionData } = region;
    return { updateOne: { filter: { _id }, update: { $set: regionData }, upsert: true } };
  });
  if (regionOps.length > 0) await statesCollection(db).bulkWrite(regionOps, { ordered: false });
  log(`Seeded ${bundle.length} SU regions (${preset})`);
}

export async function seedRUParties(
  db: Db,
  log: (msg: string) => void,
  // Threaded so party tiers resolve against the ACTIVE preset. This was
  // hardcoded to "1979-default", which seeded the one-party ruling party
  // (CPSU / SED) at "minor" tier in a 1953 world — starting the regime on
  // minor-tier AP/PS caps until partyTierTurn self-corrected from Org.
  preset: string
) {
  const { ruParties } = await import("@/lib/countries/ru/data/ruParties");
  const { isPartyValidForPreset, prunePresetMismatchedDefaultParties } =
    await import("@/lib/seeds/ensureDefaultParties");
  // The roster also holds the modern Russian parties. Written into a Soviet
  // world they took numbers 1 to 7, and the CPSU's regional branches, which are
  // filed under party 1, were then deleted as another party's leftovers.
  await prunePresetMismatchedDefaultParties(db, ruParties as PartySeed[], preset);
  const roster = (ruParties as PartySeed[]).filter((party) => isPartyValidForPreset(party, preset));
  const now = new Date();
  for (const party of roster) {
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
        tier: resolveSeedPartyTier(party, preset),
        transactionApprovalMode: partyData.transactionApprovalMode ?? "double",
        createdAt: now,
        updatedAt: now,
      } as PoliticalParty;
      await politicalPartiesCollection(db).insertOne(doc);
    }
  }
  log(`Seeded ${roster.length} SU parties`);
}

export async function seedRUDemographics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  includeRepublics = false
) {
  if (reset) {
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId: "RU" });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId: "RU" });
  }

  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model("RU", era);
  if (!model) {
    log("[SU] no Layer-1 model — skipping demographics");
    return;
  }
  const regionDemographics = buildModelRegionDemographics(model).filter(
    (row) => includeRepublics || !row._id.startsWith("SU_")
  );
  for (const raw of regionDemographics) {
    const { _id, groups: _groups, ...demoData } = raw;
    await stateDemographicsCollection(db).updateOne({ _id }, { $set: demoData }, { upsert: true });
  }

  // Derive the electorate lean onto the states docs. Without this the regions
  // read as "lean not yet derived" and drop out of policy-distance scoring.
  const { persistRegionLeans } = await import("@/lib/admin/seed/persistRegionLeans");
  const leanCount = await persistRegionLeans(db, regionDemographics, preset);

  // Turnout modifier rows (spec §5.1) — one per region, all modifiers 0.
  // The reset branch above already clears them; this fills the gap where they
  // were deleted but never re-seeded.
  const { ruDemographicTurnout } = await import("@/lib/countries/ru/data/ruDemographicTurnout");
  for (const turnout of ruDemographicTurnout) {
    const { _id, ...turnoutData } = turnout;
    await stateDemographicTurnoutCollection<Document>(db).updateOne(
      { _id: _id as never },
      { $set: turnoutData },
      { upsert: true }
    );
  }

  log(
    `[SU] Seeded ${regionDemographics.length} region demographics + ${ruDemographicTurnout.length} turnout rows + ${leanCount} region leans (era ${era})`
  );
}

const RU_REGION_IDS = [
  "CEN",
  "NWR",
  "NOR",
  "CBE",
  "VOL",
  "NCA",
  "URA",
  "WSB",
  "ESB",
  "FEA",
  "KAZ",
  "TRA",
  "CAS",
  "MOL",
];

/** Retired pre-split USSR region IDs. These now exist as separate countries. */
export const RU_RETIRED_REGION_IDS = ["UKR", "BEL", "BLT"] as const;

const RU_RETIRED_REGION_STORES = [
  "macroMetrics",
  "politicalMetrics",
  "stateBaselines",
  "stateBudgets",
] as const;

export async function purgeRetiredRuRegionDocs(db: Db): Promise<number> {
  const ids = [...RU_RETIRED_REGION_IDS];
  const results = await Promise.all(
    RU_RETIRED_REGION_STORES.map((store) =>
      db.collection(store).deleteMany({ _id: { $in: ids } as never })
    )
  );
  return results.reduce((total, result) => total + result.deletedCount, 0);
}

export async function seedRUStateMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  includeRepublics = false
) {
  if (reset) {
    await Promise.all([
      macroMetricsCollection<Document>(db).deleteMany({ _id: { $in: RU_REGION_IDS } as never }),
      purgeRetiredRuRegionDocs(db),
    ]);
  }
  const { ruStateMetrics } = await import("@/lib/countries/ru/data/ruStateMetrics");
  const { getRegionMetricPresets, applyMetricPresetToMetrics } =
    await import("@/lib/seeds/metricPresets");
  const { writeSplitMetrics } = await import("@/lib/macroMetrics/split");
  for (const metric of ruStateMetrics) {
    // The base bundle is authored as ~1979 values; the 1953 preset overlays its
    // era-authored values so seeded metrics match the 1953-adjusted baselines
    // (no decay glide from turn 1). Other presets have no RU overlay (no-op).
    const overlay = getRegionMetricPresets("RU", String(metric._id), preset);
    const withPresets = overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
    // SP5: split write — RU is playable, so the splitter emits ONLY the
    // macroMetrics doc (subsumes SP4's strip at seed time).
    await writeSplitMetrics(db, { ...withPresets, countryId: "RU" } as StateMetrics);
  }
  if (includeRepublics && (preset === "1953-default" || preset === "1979-default")) {
    const { buildColdWarRepublicMetrics } = await import("./data/coldWarRepublicMetrics");
    for (const metric of buildColdWarRepublicMetrics(preset)) await writeSplitMetrics(db, metric);
  }
  log(`Seeded ${ruStateMetrics.length} SU state metrics (preset: ${preset})`);
}

export async function seedRUBaselines(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  includeRepublics = false
) {
  if (reset) {
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: { $in: RU_REGION_IDS } as never,
    });
  }
  const { ruStateBaselines } = await import("@/lib/countries/ru/data/ruStateBaselines");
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
  for (const raw of ruStateBaselines) {
    const adjusted = is1953
      ? applyEra1953BaselineAdjustments(raw)
      : is1979
        ? applyEra1979BaselineAdjustments(raw)
        : raw;
    // Align decay targets with the authored era metric values (UK/DE/JP pattern):
    // the overlay wins over the generic era shifts for every path it covers.
    const overlay = getRegionMetricPresets("RU", String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(adjusted, overlay) : adjusted;
    const { _id, ...baselineData } = baseline;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }
  if (includeRepublics && (preset === "1953-default" || preset === "1979-default")) {
    const { buildColdWarRepublicMetrics } = await import("./data/coldWarRepublicMetrics");
    const { makeEasternBlocBaselines } = await import("@/lib/seeds/shared/easternBlocMetrics");
    for (const baseline of makeEasternBlocBaselines(buildColdWarRepublicMetrics(preset))) {
      const { _id, ...data } = baseline;
      await stateBaselinesCollection(db).updateOne({ _id }, { $set: data }, { upsert: true });
    }
  }
  log(`Seeded ${ruStateBaselines.length} SU baselines (preset: ${preset})`);
}

/**
 * Seed the RU governmentFormations doc. Cold War presets link the seated
 * Soviet Premier; the 1991 Union preset opens a neutral pending formation
 * because its historical executive roster has not been authored.
 */
export async function seedRUGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset: string
) {
  const { buildRuGovernmentFormation } =
    await import("@/lib/countries/ru/data/ruGovernmentFormation");
  const now = new Date();
  const doc = await buildRuGovernmentFormation(db, now, preset);
  if (!doc) {
    log("RU government formation skipped (no RU regions in this preset)");
    return;
  }
  const { _id, ...formationData } = doc;
  await governmentFormationsCollection<Document>(db).updateOne(
    { _id: _id as never },
    { $set: { ...formationData, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  const chamber =
    preset === "1991-default" ? "Congress" : preset === "2027-default" ? "Duma" : "Union";
  log(`Seeded RU government formation (${doc.status}, ${doc.totalSeats} ${chamber} seats)`);
}
