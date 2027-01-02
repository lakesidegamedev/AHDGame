import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { buildOpeningOrgByPartyName } from "./openingOrgFromSeats";
import { ObjectId, type Db } from "mongodb";
import { writeSplitMetricsBulk } from "@/lib/macroMetrics/split";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";

export type ModernTransitionCountryId = "PL" | "RO" | "RU" | "BG";

/**
 * Generic modern (2027-default) seed path for the post-communist transition
 * democracies — Poland and Romania — and the Russian Federation. Cold-War
 * PL/RO/RU (1953/1979) keep their guard
 * in bootstrapGameWorld and seed via seedEasternBlocCountry; this file never
 * runs there. Other modern presets (1991/2019/...) are out of scope: their
 * roster claims stay as they were, exactly like the HU 2027 path in seedHU.
 *
 * Each step is gated on `preset === "2027-default"` and, under reset, wipes
 * only its own country's rows first — so a 2027 reset never leaves stale
 * PZPR/PMR/PCR-era regions, parties, orgs, demographics, metrics, or
 * baselines behind, and a 1953/1979/1991 reset is untouched.
 */
function isModernTransitionPreset(preset: string): boolean {
  return preset === "2027-default";
}

async function loadRegionBundle(countryId: ModernTransitionCountryId): Promise<State[]> {
  if (countryHasFeature("plAdmin", countryId)) {
    const { plRegions2027 } = await import("@/lib/countries/pl/data/plRegions2027");
    return [...plRegions2027];
  }
  if (countryHasFeature("ruAdmin", countryId)) {
    const { ruRegions2027 } = await import("@/lib/countries/ru/data/ruRegions2027");
    return [...ruRegions2027];
  }
  if (countryHasFeature("bgAdmin", countryId)) {
    const { bgRegions2027 } = await import("@/lib/countries/bg/data/bgRegions2027");
    return [...bgRegions2027];
  }
  const { roRegions2027 } = await import("@/lib/countries/ro/data/roRegions2027");
  return [...roRegions2027];
}

async function loadPartySeeds(countryId: ModernTransitionCountryId): Promise<PartySeed[]> {
  if (countryHasFeature("plAdmin", countryId)) {
    const { plParties } = await import("@/lib/countries/pl/data/plParties");
    return [...plParties];
  }
  if (countryHasFeature("ruAdmin", countryId)) {
    const { ruParties } = await import("@/lib/countries/ru/data/ruParties");
    return [...ruParties];
  }
  if (countryHasFeature("bgAdmin", countryId)) {
    const { bgParties } = await import("@/lib/countries/bg/data/bgParties");
    return [...bgParties];
  }
  const { roParties } = await import("@/lib/countries/ro/data/roParties");
  return [...roParties];
}

export async function seedModernTransitionRegions(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  if (!isModernTransitionPreset(preset)) {
    log(`[${countryId}] skipping modern regions (preset ${preset})`);
    return;
  }
  if (reset) {
    await statesCollection<Document>(db).deleteMany({ countryId });
  }
  const bundle = await loadRegionBundle(countryId);
  const regionOps = bundle.map((region) => {
    const { _id, ...regionData } = region;
    return { updateOne: { filter: { _id }, update: { $set: regionData }, upsert: true } };
  });
  if (regionOps.length > 0) await statesCollection(db).bulkWrite(regionOps, { ordered: false });
  log(`Seeded ${bundle.length} ${countryId} regions (${preset})`);
}

export async function seedModernTransitionParties(
  db: Db,
  log: (msg: string) => void,
  preset: string | undefined,
  countryId: ModernTransitionCountryId
) {
  let activePreset = preset;
  if (!activePreset) {
    activePreset = await getGameStatePresetOrDefault(db);
  }
  if (!isModernTransitionPreset(activePreset)) {
    log(`[${countryId}] skipping modern parties (preset ${activePreset})`);
    return;
  }
  const seeds = await loadPartySeeds(countryId);
  const { selectPartyRosterForPreset, prunePresetMismatchedDefaultParties } =
    await import("@/lib/seeds/ensureDefaultParties");

  await prunePresetMismatchedDefaultParties(db, seeds, activePreset);

  const filtered = selectPartyRosterForPreset(seeds, activePreset);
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
  log(`Seeded ${filtered.length} ${countryId} parties (preset: ${activePreset})`);
}

export async function seedModernTransitionDemographics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  if (!isModernTransitionPreset(preset)) {
    log(`[${countryId}] skipping modern demographics (preset ${preset})`);
    return;
  }
  if (reset) {
    await stateDemographicsCollection<Document>(db).deleteMany({ countryId });
    await stateDemographicTurnoutCollection<Document>(db).deleteMany({ countryId });
  }
  const { getCountryLayer1Model, buildModelRegionDemographics } =
    await import("@/lib/seeds/international");
  const { strictEraForPreset } = await import("@/lib/seeds/presetSelector");
  const era = strictEraForPreset(preset);
  const model = getCountryLayer1Model(countryId, era);
  if (!model) {
    log(`[${countryId}] no Layer-1 model — skipping demographics`);
    return;
  }
  const regionDemographics = buildModelRegionDemographics(model);
  for (const raw of regionDemographics) {
    const { _id: demoId, groups: _groups, ...demoData } = raw;
    await stateDemographicsCollection(db).updateOne(
      { _id: demoId },
      { $set: demoData },
      { upsert: true }
    );
  }
  log(`[${countryId}] Seeded ${regionDemographics.length} region demographics (era ${era})`);
}

async function loadMetricsBundle(
  countryId: ModernTransitionCountryId,
  preset: string
): Promise<StateMetrics[]> {
  const { getRegionMetricPresets, applyMetricPresetToMetrics } =
    await import("@/lib/seeds/metricPresets");
  if (countryHasFeature("roAdmin", countryId)) {
    const { roStateMetrics2027 } = await import("@/lib/countries/ro/data/roStateMetrics2027");
    return roStateMetrics2027.map((metric) => {
      const overlay = getRegionMetricPresets("RO", String(metric._id), preset);
      return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
    });
  }
  if (countryHasFeature("ruAdmin", countryId)) {
    const { ruStateMetrics2027 } = await import("@/lib/countries/ru/data/ruStateMetrics2027");
    return ruStateMetrics2027.map((metric) => {
      const overlay = getRegionMetricPresets("RU", String(metric._id), preset);
      return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
    });
  }
  if (countryHasFeature("bgAdmin", countryId)) {
    const { bgStateMetrics2027 } = await import("@/lib/countries/bg/data/bgStateMetrics2027");
    return bgStateMetrics2027.map((metric) => {
      const overlay = getRegionMetricPresets("BG", String(metric._id), preset);
      return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
    });
  }
  const { plStateMetrics2027 } = await import("@/lib/countries/pl/data/plStateMetrics2027");
  return plStateMetrics2027.map((metric) => {
    const overlay = getRegionMetricPresets("PL", String(metric._id), preset);
    return overlay ? applyMetricPresetToMetrics(metric, overlay) : metric;
  });
}

export async function seedModernTransitionStateMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  if (!isModernTransitionPreset(preset)) {
    log(`[${countryId}] skipping modern state metrics (preset ${preset})`);
    return;
  }
  const bundle = await loadMetricsBundle(countryId, preset);
  if (reset) {
    await macroMetricsCollection<Document>(db).deleteMany({
      _id: { $in: bundle.map((m) => m._id) } as never,
    });
  }
  // SP5: split write — macro slice -> macroMetrics (all countries), political
  // remainder -> stateMetrics (non-playables). countryId stamped for routing.
  await writeSplitMetricsBulk(
    db,
    bundle.map((m) => ({ ...m, countryId }) as StateMetrics)
  );
  log(`Seeded ${bundle.length} ${countryId} state metrics (${preset})`);
}

type MetricCategory = Exclude<keyof StateMetrics, "_id" | "lastUpdated">;

const BASELINE_CATEGORIES: MetricCategory[] = [
  "economic",
  "education",
  "healthcare",
  "infrastructure",
  "publicSafety",
  "environment",
  "social",
  "governance",
  "population",
  "mediaInformation",
];

/**
 * Baselines derive 1:1 from the seeded metrics bundle (same algorithm as
 * roStateBaselines2027, which this reproduces for RO). One code path for both
 * countries; the RO-authored file stays the cross-check, not a second writer.
 */
export function metricsToBaselines(metrics: StateMetrics[]): StateMetricBaseline[] {
  return metrics.map((metric) => {
    const baselines: Record<string, Record<string, number>> = {};
    for (const cat of BASELINE_CATEGORIES) {
      const values: Record<string, number> = {};
      for (const [key, entry] of Object.entries(
        (metric[cat] ?? {}) as Record<string, StateMetricValue | undefined>
      )) {
        if (entry) values[key] = entry.value;
      }
      baselines[cat] = values;
    }
    return { _id: String(metric._id), baselines };
  });
}

export async function seedModernTransitionBaselines(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  if (!isModernTransitionPreset(preset)) {
    log(`[${countryId}] skipping modern baselines (preset ${preset})`);
    return;
  }
  const bundle = await loadMetricsBundle(countryId, preset);
  const { getRegionMetricPresets, applyMetricPresetToBaseline } =
    await import("@/lib/seeds/metricPresets");
  if (reset) {
    await stateBaselinesCollection<Document>(db).deleteMany({
      _id: { $in: bundle.map((m) => String(m._id)) } as never,
    });
  }
  const derived = metricsToBaselines(bundle);
  for (const raw of derived) {
    const overlay = getRegionMetricPresets(countryId, String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(raw, overlay) : raw;
    const { _id, ...baselineData } = baseline;
    await stateBaselinesCollection(db).updateOne({ _id }, { $set: baselineData }, { upsert: true });
  }
  log(`Seeded ${derived.length} ${countryId} baselines (preset: ${preset})`);
}

/** Strength of a party registered in a country but without lower-chamber seats. */
const MINOR_PARTY_OPENING_ORG = 10;

async function loadOpeningDeputies(
  countryId: ModernTransitionCountryId
): Promise<readonly HistoricalSeat[]> {
  const { SEAT_GROUPS_2027 } = await import("@/lib/constants/historicalSeatsTables");
  const lower = new Set(["sejmDeputy", "deputy", "assemblyDeputy", "dumaDeputy"]);
  return (SEAT_GROUPS_2027[countryId] ?? []).filter((seat) => lower.has(seat.officeType));
}

/**
 * Democratic state-party org: one presence row per region x 2027 party so the
 * modern parties are registered everywhere (the swing-flow engine's defense
 * reads `registration`; without rows every party sits at the newcomer
 * baseline). Strength follows each party's opening lower-chamber seat share.
 * Under reset the country's rows are wiped first,
 * which also clears stale Cold-War org rows for these regions.
 */
export async function seedModernTransitionStatePartyOrg(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  if (!isModernTransitionPreset(preset)) {
    log(`[${countryId}] skipping modern state party org (preset ${preset})`);
    return;
  }
  if (reset) {
    await statePartyOrgCollection<Document>(db).deleteMany({ countryId });
  }
  const bundle = await loadRegionBundle(countryId);
  const parties = await politicalPartiesCollection(db)
    .find({ countryId, isDefault: true })
    .toArray();
  const openingOrg = buildOpeningOrgByPartyName(await loadOpeningDeputies(countryId));
  const now = new Date();
  let total = 0;
  for (const region of bundle) {
    for (const party of parties) {
      const partyId = String(party.sequentialId);
      const row: Omit<StatePartyOrg, "createdAt" | "updatedAt"> = {
        _id: `${String(region._id)}_${partyId}`,
        countryId,
        stateId: String(region._id),
        partyId,
        organization: openingOrg.get(party.name) ?? MINOR_PARTY_OPENING_ORG,
        registration: openingOrg.get(party.name) ?? MINOR_PARTY_OPENING_ORG,
        chairId: null,
        viceChairId: null,
        treasurerId: null,
        treasury: 0,
        stateTaxRate: 0,
        politicalStrength: 0,
        hasPresence: true,
        consecutiveLosses: 0,
      };
      const { _id, ...orgData } = row;
      await statePartyOrgCollection(db).updateOne(
        { _id },
        { $set: { ...orgData, updatedAt: now }, $setOnInsert: { createdAt: now } },
        { upsert: true }
      );
      total++;
    }
  }
  log(`Seeded ${total} ${countryId} state party org entries across ${parties.length} parties`);
}

/** Open the 2027 lower chamber's parliamentary formation cycle. */
export async function seedModernTransitionGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  if (!isModernTransitionPreset(preset)) return;
  if (countryHasFeature("ruAdmin", countryId)) return; // Presidential formation is seeded by seedRUGovernmentFormation.
  if (countryHasFeature("bgAdmin", countryId)) return; // The 240-seat formation is seeded by seedBG2027.
  const now = new Date();
  const totalSeats = countryHasFeature("plAdmin", countryId) ? 460 : 331;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;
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
    majorityThreshold,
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
  log(`Seeded ${countryId} government formation document (pending, ${totalSeats} seats)`);
}

export async function seedPLGovernmentFormation(
  db: Db,
  log: (msg: string) => void,
  preset: string
) {
  if (preset !== "2027-default") return;
  const { buildPlGovernmentFormation } =
    await import("@/lib/countries/pl/data/plGovernmentFormation");
  const now = new Date();
  const doc = await buildPlGovernmentFormation(db, now);
  const { _id, ...formationData } = doc;
  await governmentFormationsCollection(db).updateOne(
    { _id },
    { $set: { ...formationData, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  log(`Seeded PL government formation (${doc.status})`);
}

/** Full 2027 substrate for one transition country, in dependency order (org last: it reads back the seeded parties). */
export async function seedModernTransitionCountry(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  countryId: ModernTransitionCountryId
) {
  await seedModernTransitionRegions(db, reset, log, preset, countryId);
  await seedModernTransitionParties(db, log, preset, countryId);
  await seedModernTransitionDemographics(db, reset, log, preset, countryId);
  await seedModernTransitionStateMetrics(db, reset, log, preset, countryId);
  await seedModernTransitionBaselines(db, reset, log, preset, countryId);
  await seedModernTransitionStatePartyOrg(db, reset, log, preset, countryId);
  await seedModernTransitionGovernmentFormation(db, log, preset, countryId);
}

// Shared with offline modeled-opening derivation; seeding keeps the same inputs.
export { loadMetricsBundle as loadModernTransitionMetricsBundle };
