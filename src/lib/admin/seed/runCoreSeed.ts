import { seedDemographics } from "./seedDemographics";
import { isPartyValidForPreset } from "@/lib/seeds/ensureDefaultParties";
import { ensureUSMinorPartyOrgs } from "@/lib/countries/us/seedMinorPartyOrgs";
import { statePopulationUpdate } from "./rules/statePopulationUpdate";
import { ObjectId, type Db } from "mongodb";
import { assertKnownSeedPreset, strictEraForPreset } from "@/lib/seeds/presetSelector";
import { selectStatesBundleForPreset } from "./seedStates";
import { policies } from "@/lib/seeds/reference/policies";
import { gameConfig } from "@/lib/seeds/reference/gameConfig";
import { STALE_PER_WORLD_GAME_CONFIG_UNSET, coreGameConfigUpdate } from "./coreGameConfigUpdate";
import { politicalParties } from "@/lib/seeds/reference/politicalParties";
import { resolveSeedPartyTier } from "@/lib/seeds/defaultPartyTiers";
import { generateStatePartyOrg } from "@/lib/countries/us/data/usStatePartyOrg";
import { stateBaselines } from "@/lib/countries/us/data/usStateBaselines";
import { legislationTypes } from "@/lib/seeds/reference/legislationTypes";
import { adminLegislationTypes } from "@/lib/seeds/reference/legislationTypes.admin";
import { getAchievementDocsForSeed } from "@/lib/seeds/achievements";
import { getNextSequentialId, resetPartyCounters } from "@/lib/db/sequentialId";
import { seedBudgets } from "./seedBudgets";
import { seedRegionMetrics } from "./seedRegionMetrics";
import { seedStateResourceCapacity } from "./seedStateResourceCapacity";
import { seedStateSectorSpecializations } from "./seedStateSectorSpecializations";
import { seedInternationalOrganizations } from "./seedInternationalOrganizations";
import { seedTradeLanes } from "./seedTradeLanes";
import { seedCountryAlignments } from "@/lib/alignment/seedAlignment";
import { COUNTRY_ORDER } from "@/lib/constants/countries";
import { getPresetById } from "@/lib/seats/rules/historicalSeats";
import { seedStrategicSectors } from "./seedStrategicSectors";
import { seedMilitaryUnits } from "./seedMilitaryUnits";
import {
  captureSeedRosterUpkeepPin,
  clearSeedRosterUpkeepPinCache,
} from "@/lib/military/seedRosterUpkeepPin";
import { seedNationalManpower } from "./seedNationalManpower";
import { seedCabinetEstates } from "./seedCabinetEstates";
import { seedEnergyPlants } from "./seedEnergyPlants";
import { seedInfraProjects } from "./seedInfraProjects";
import { seedCongressionalDistricts } from "@/lib/redistricting/seedDistricts";
import type { Achievement } from "@/lib/db/types/achievement";
import type { PoliticalParty } from "@/lib/db/types/party";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stateBaselinesCollection } from "@/lib/db/repositories/stateBaselines";
import { achievementsCollection } from "@/lib/db/repositories/achievements";
import { characterAchievementsCollection } from "@/lib/db/repositories/characterAchievements";
import { formulaGrantsCollection } from "@/lib/db/repositories/formulaGrants";
import { policiesCollection } from "@/lib/db/repositories/policies";

/**
 * Collections cleared by `runSeed`'s reset branch, scoped explicitly to US rows
 * (`countryId` / `stateIds`) or US reference data (`global`) so other countries'
 * packs stay intact. Excludes `gameConfig` (cleared per-field via
 * {@link STALE_PER_WORLD_GAME_CONFIG_UNSET}) and `stateRegistrationPool` (only
 * populated by `seedRegistrationLanes` in `bootstrapGameWorld`).
 */
/** `runSeed` is the US pack; every other country has its own seeder. */
const US_COUNTRY_ID = "US";

export type ResetDropScope = "countryId" | "stateIds" | "global";

export const RESET_DROP_COLLECTIONS: ReadonlyArray<{
  name: string;
  scope: ResetDropScope;
  note?: string;
}> = [
  { name: "states", scope: "countryId" },
  { name: "stateDemographics", scope: "countryId" },
  { name: "demographicDefaults", scope: "countryId" },
  { name: "politicalParties", scope: "countryId" },
  { name: "statePartyOrg", scope: "countryId" },
  { name: "politicalMetrics", scope: "countryId" },
  {
    name: "macroMetrics",
    scope: "countryId",
    note:
      "Dropped for the same reason politicalMetrics is: the seeders UPSERT, so " +
      "without a delete every field the new preset does not write survives — " +
      "including accreted engine state (simBaseline, trend, outputGap) and any " +
      "region the old preset had and the new one does not. Categorised " +
      "`reference`, so resetGameWorld's runtime sweep does not cover it either.",
  },
  { name: "federalBudget", scope: "countryId" },
  { name: "stateBudgets", scope: "countryId" },
  { name: "stateResourceCapacity", scope: "countryId" },
  { name: "congressionalDistricts", scope: "countryId" },
  { name: "stateSectorSpecializations", scope: "countryId" },
  {
    name: "stateBaselines",
    scope: "stateIds",
    note: "`_id` IS the region id and no seeder stamps a countryId, so scope by the preset's US bundle.",
  },
  {
    name: "stateMetricBaselines",
    scope: "stateIds",
    note: "RETIRED — a legacy parallel of stateBaselines that no seeder has written since everything was pointed at stateBaselines. Cleared so a reset removes the stragglers the manifest note describes.",
  },
  {
    name: "stateMetrics",
    scope: "stateIds",
    note: "RETIRED — replaced by macroMetrics + the politicalMetrics board; nothing reads or writes it. Listed so a reset clears what an older build left behind.",
  },
  {
    name: "policies",
    scope: "global",
    note: "Two rows, not country-scoped, fully rebuilt below.",
  },
  {
    name: "legislationTypes",
    scope: "global",
    note: "The whole catalog is rebuilt below from `legislationTypes` + the admin set + the projected political laws.",
  },
  {
    name: "formulaGrants",
    scope: "global",
    note: "US-only by construction — seedBudgets drops and rebuilds it.",
  },
];

export {
  STALE_MARKET_MODE_STAMP_UNSET,
  STALE_PER_WORLD_GAME_CONFIG_UNSET,
} from "./coreGameConfigUpdate";

export type RunSeedOptions = {
  db: Db;
  reset?: boolean;
  /** Required reset-preset id (e.g. `"2019-default"`): calibrates US party caps/Org. */
  preset: string;
  /**
   * Run seeders that read `states` ({@link runRegionDerivedStage}); defaults true for
   * standalone callers, while `seedAllCountryData` passes false to defer until all countries seed.
   */
  includeRegionDerived?: boolean;
  /**
   * Seed the US budget bundle (defaults true for standalone callers; `seedAllCountryData`
   * passes false because `bootstrapGameWorld` invokes `seedBudgets` after writing config gates).
   */
  includeBudgets?: boolean;
  log?: (msg: string) => void;
};

/**
 * US reference data seed used by CLI (`scripts/seed.ts`), token `/api/seed`, auto-seed,
 * and `bootstrapGameWorld` (first step). Owns achievements, states, parties, legislation types, etc.
 *
 * Callers must supply a connected `db` (CLI uses `connectDb()` in `scripts/seed.ts`).
 */
export async function runSeed(
  options: RunSeedOptions
): Promise<{ seeded: boolean; message: string }> {
  const {
    db,
    reset = false,
    preset,
    includeRegionDerived = true,
    includeBudgets = true,
    log = console.log,
  } = options;

  assertKnownSeedPreset(preset);

  // Build US state-party-org rows scaled to the preset's presidential-margin
  // baseline (2019 → 2020 results, 1991 → 1988 results). `seedRegistrationLanes`
  // later overwrites `.organization` per the preset's lane templates; the
  // cap contributions computed here remain the starting point.
  const statePartyOrg = generateStatePartyOrg(preset);

  // Seed achievements if empty (runs regardless of main seed status)
  const achievementCount = await achievementsCollection<Document>(db).countDocuments();
  let achievementDocs: Array<Achievement & { _id: ObjectId }>;
  if (achievementCount === 0) {
    achievementDocs = getAchievementDocsForSeed();
    await achievementsCollection(db).insertMany(achievementDocs);
    await achievementsCollection<Document>(db)
      .createIndex({ slug: 1 }, { unique: true })
      .catch(() => {});
    await characterAchievementsCollection<Document>(db)
      .createIndex({ characterId: 1, achievementId: 1 }, { unique: true })
      .catch(() => {});
    await characterAchievementsCollection<Document>(db)
      .createIndex({ achievementId: 1 })
      .catch(() => {});
    log(`Seeded ${achievementDocs.length} achievements`);
  } else {
    achievementDocs = (await achievementsCollection(db).find({}).toArray()) as Array<
      Achievement & { _id: ObjectId }
    >;
  }

  // Grant all achievements to admin characters (runs every seed)
  if (achievementDocs.length > 0) {
    const adminUsers = await usersCollection(db)
      .find({ $or: [{ isAdmin: true }, { role: "admin" }] })
      .toArray();
    const adminUserIds = adminUsers.map((u) => u._id);
    const adminCharacters =
      adminUserIds.length > 0
        ? await charactersCollection(db)
            .find({ userId: { $in: adminUserIds } })
            .toArray()
        : [];
    let adminGrants = 0;
    for (const char of adminCharacters) {
      for (const a of achievementDocs) {
        try {
          await characterAchievementsCollection<Document>(db).insertOne({
            _id: new ObjectId(),
            characterId: char._id,
            achievementId: a._id,
            earnedAt: new Date(),
          });
          adminGrants++;
        } catch {
          // Ignore duplicate (already has achievement)
        }
      }
    }
    if (adminGrants > 0) {
      log(
        `Granted all achievements to ${adminCharacters.length} admin character(s) (${adminGrants} total grants)`
      );
    }
  }

  // Check if already seeded (states collection has data and reset not requested)
  if (!reset) {
    const stateCount = await statesCollection<Document>(db).countDocuments();
    const nationalBudgetCount = await federalBudgetCollection(db).countDocuments();
    const stateBudgetCount = await stateBudgetsCollection<Document>(db).countDocuments();
    const formulaGrantCount = await formulaGrantsCollection<Document>(db).countDocuments();
    const budgetsSeeded = nationalBudgetCount > 0 && stateBudgetCount > 0 && formulaGrantCount > 0;

    if (stateCount > 0 && budgetsSeeded) {
      return {
        seeded: false,
        message: `Database already seeded (${stateCount} states and budget collections found). Use reset=true to re-seed.`,
      };
    }
  }

  // Preset-aware US states bundle (declared before reset so delete keys match seed ids).
  const statesBundle = selectStatesBundleForPreset(preset);

  if (reset) {
    // Scoped to the US, because that is all `runSeed` rebuilds. See
    // RESET_DROP_COLLECTIONS for the measured cost of doing this globally.
    const usStateIds = statesBundle.map((st) => st._id as string);
    let deleted = 0;
    for (const entry of RESET_DROP_COLLECTIONS) {
      const filter =
        entry.scope === "countryId"
          ? { countryId: US_COUNTRY_ID }
          : entry.scope === "stateIds"
            ? { _id: { $in: usStateIds } }
            : {};
      try {
        const res = await db.collection<{ _id: string | ObjectId }>(entry.name).deleteMany(filter);
        deleted += res.deletedCount ?? 0;
      } catch (error) {
        throw new Error(`RESET cleanup failed while clearing ${entry.name}`, {
          cause: error,
        });
      }
    }
    // gameConfig is NOT dropped — see RESET_DROP_COLLECTIONS. Clear only the
    // per-world markers the turn engine stamped onto it, so the operational
    // half of the document (maintenance, webhooks, feature gates) survives.
    try {
      await gameConfigCollection(db).updateOne(
        { _id: gameConfig._id },
        { $unset: STALE_PER_WORLD_GAME_CONFIG_UNSET }
      );
    } catch (error) {
      throw new Error("RESET cleanup failed while clearing per-world gameConfig markers", {
        cause: error,
      });
    }
    // Reset the US party counter so the US parties deleted above get consistent
    // ids on re-insert. Scoped: the other 23 countries' parties are untouched by
    // this function, so wiping their counters would hand the next insert a
    // colliding seqId.
    await resetPartyCounters(db, [US_COUNTRY_ID]);
    log(
      `RESET mode: cleared ${deleted} US row(s) across ${RESET_DROP_COLLECTIONS.length} collections`
    );
  }

  for (const state of statesBundle) {
    const update = statePopulationUpdate(state, reset);
    await statesCollection(db).updateOne({ _id: state._id }, update, { upsert: true });
  }
  log(`Seeded ${statesBundle.length} states (${preset})`);

  // Country runtime state (per-country mutable fields promoted out of
  // COUNTRY_CONFIGS). Idempotent — skips countries that already have a doc,
  // so reset paths don't clobber in-flight runtime mutations.
  const { seedAllCountryStates } = await import("@/lib/countryState/seed");
  const countryStateResult = await seedAllCountryStates(db, preset);
  log(
    `Seeded countryState: created=${countryStateResult.created}, skipped=${countryStateResult.skipped}`
  );

  // Policies
  for (const policy of policies) {
    await policiesCollection(db).updateOne({ _id: policy._id }, { $set: policy }, { upsert: true });
  }
  log(`Seeded ${policies.length} policies`);

  const is1991 = preset === "1991-default";
  const era = strictEraForPreset(preset);
  const seededDemographicsCount = await seedDemographics(db, reset, log, preset);

  // Persist seedYear alongside gameConfig; non-reset runs preserve marketSystemMode
  // via `$setOnInsert` so partial seeds never downgrade a running world, whereas
  // reset runs overwrite it to the reference tier (`coreGameConfigUpdate`).
  const seedYear = parseInt(era, 10);
  await gameConfigCollection(db).updateOne(
    { _id: gameConfig._id },
    coreGameConfigUpdate(reset, seedYear),
    { upsert: true }
  );
  log("Seeded game config");

  // Political parties — sort by seedOrder to guarantee deterministic sequentialId assignment
  const now = new Date();
  const sortedParties = politicalParties
    .filter((party) => isPartyValidForPreset(party, preset))
    .sort((a, b) => (a.seedOrder ?? 999) - (b.seedOrder ?? 999));
  for (const party of sortedParties) {
    const { seedOrder: _seedOrder, validForPresets: _validForPresets, ...partyData } = party;
    // Check if party already exists by name + country
    const existing = await politicalPartiesCollection(db).findOne({
      name: party.name,
      countryId: party.countryId,
    });

    if (existing) {
      // Update existing party (preserve _id and sequentialId)
      await politicalPartiesCollection(db).updateOne(
        { _id: existing._id },
        { $set: { ...partyData, updatedAt: now } }
      );
    } else {
      // Insert new party with generated _id and sequentialId
      const sequentialId = await getNextSequentialId(db, "party", party.countryId);
      const doc: PoliticalParty = {
        _id: new ObjectId(),
        sequentialId,
        ...partyData,
        tier: resolveSeedPartyTier(party, preset),
        createdAt: now,
        updatedAt: now,
      };
      await politicalPartiesCollection(db).insertOne(doc);
    }
  }
  log(`Seeded ${sortedParties.length} political parties`);

  // State party org
  for (const org of statePartyOrg) {
    await statePartyOrgCollection(db).updateOne(
      { _id: org._id },
      { $set: { ...org, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
  }
  log(`Seeded ${statePartyOrg.length} state party org entries`);
  await ensureUSMinorPartyOrgs(db, preset);

  // Congressional districts (US House redistricting model). Seeded after states
  // + parties + state-party-org so apportionment (state.houseDistricts) and
  // registration pools are available. Idempotent; cosmetic until the
  // redistrictingEnabled flag is turned on.
  const districtResult = await seedCongressionalDistricts(db, { now, log, preset });
  log(`Seeded ${districtResult.seeded} congressional districts`);

  // State metrics — preset-aware. 2019-era uses the modern dataset; 1991-era
  // uses `stateMetrics1991` (derived via `applyEra1991Adjustments`).
  // `reset: false` here — `runCoreSeed` already dropped `stateMetrics` above
  // in the RESET branch, so `seedRegionMetrics`'s own drop would double up.
  await seedRegionMetrics(db, false, log, preset);

  // Seed year for the projected political legislation catalog below.
  const { resolveWorldSeedYear } = await import("@/lib/era/context");
  const politicalSeedYear = await resolveWorldSeedYear(db, preset);

  // Political metrics v1 is NOT seeded here. It is gated on region existence as
  // well as on the playable/board roster, so running it at this point covers the
  // US alone and `runRegionDerivedStage` then re-seeds the same rows for every
  // country — the reason it was observed running three times per reset. The
  // stage is reached on every path that reaches this one: `seedAllCountryData`
  // calls it explicitly, and the standalone callers get it via
  // `includeRegionDerived`, which defaults true.

  // State baselines — preset-aware. Era adjustments apply the same field-level
  // shifts as the era stateMetrics so freshly-seeded worlds have baselines
  // aligned with the era-floored metrics (no decay pressure on day one).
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
  const { getRegionMetricPresets, applyMetricPresetToBaseline } =
    await import("@/lib/seeds/metricPresets");
  for (const raw of stateBaselines) {
    const adjusted = is1991
      ? applyEra1991BaselineAdjustments(raw)
      : is1953
        ? applyEra1953BaselineAdjustments(raw)
        : is1979
          ? applyEra1979BaselineAdjustments(raw)
          : raw;
    // Align the US decay targets with the authored metric values (both eras).
    const overlay = getRegionMetricPresets("US", String(raw._id), preset);
    const baseline = overlay ? applyMetricPresetToBaseline(adjusted, overlay) : adjusted;
    await stateBaselinesCollection(db).updateOne(
      { _id: baseline._id },
      { $set: baseline },
      { upsert: true }
    );
  }
  log(`Seeded ${stateBaselines.length} state baselines (preset: ${preset})`);

  // Legislation types (seed + admin-created permanent)
  // First delete any deprecated types that were replaced in the rework
  const DEPRECATED_TYPE_IDS = [
    "immigration", // Split into border_security_enforcement + legal_immigration_visas
    "medicare", // Redundant with federal_healthcare_funding and drug_pricing_medicare
  ];
  const deleteResult = await legislationTypesCollection(db).deleteMany({
    _id: { $in: DEPRECATED_TYPE_IDS },
  });
  if (deleteResult.deletedCount > 0) {
    log(`Deleted ${deleteResult.deletedCount} deprecated legislation types`);
  }

  const { getProjectedPoliticalLegislationTypes } = await import("./seedPoliticalLegislation");
  const allLegislationTypes = [
    ...legislationTypes.map((lt) => ({ ...lt, source: "seed" as const })),
    ...getProjectedPoliticalLegislationTypes(politicalSeedYear).map((lt) => ({
      ...lt,
      source: "seed" as const,
    })),
    ...adminLegislationTypes.map((lt) => ({
      ...lt,
      source: "admin" as const,
      isPermanent: true,
    })),
  ];
  if (allLegislationTypes.length > 0) {
    await legislationTypesCollection(db).bulkWrite(
      allLegislationTypes.map((lt) => ({
        updateOne: { filter: { _id: lt._id }, update: { $set: lt }, upsert: true },
      })),
      { ordered: true }
    );
  }
  log(
    `Seeded ${legislationTypes.length} seed + ${adminLegislationTypes.length} admin legislation types` +
      ` + ${allLegislationTypes.length - legislationTypes.length - adminLegislationTypes.length} projected political laws`
  );

  // Budgets — preset-aware. `seedBudgets` filters its FY1991 vs FY2020 config
  // by preset (see `getNationalBudgetSeedConfigsForPreset`). Without this arg
  // a 1991 caller would briefly upsert 2019 US budgets here before
  // `bootstrapGameWorld` re-calls `seedBudgets` with the correct preset
  // (wasted work), and the `/api/seed` external endpoint — which never
  // hits the bootstrap re-call — would always end up 2019-only.
  //
  // Skipped entirely on the orchestrated path, where that re-call makes this a
  // duplicate pass — see `includeBudgets`.
  if (includeBudgets) {
    await seedBudgets(db, reset, log, preset);
  }

  // International organizations: founding members + vacant leadership rows.
  // Pass preset so era-gated membership is correct (e.g. DE not in NATO pre-1955).
  await seedInternationalOrganizations(db, log, preset);

  // Era trade walls (1953 only): the iron curtain as durable embargo lanes,
  // consumed by the trade graph and the partitioned clearing books. No-op on
  // modern presets. Runs after orgs so COMECON/NATO memberships exist first.
  await seedTradeLanes(db, log, preset);

  // Opening alignments between the era's blocs, for the countries this preset
  // contains. Idempotent: an existing row is never clobbered.
  const alignmentCountries = getPresetById(preset)?.countries ?? COUNTRY_ORDER;
  const alignmentsSeeded = await seedCountryAlignments(db, preset, alignmentCountries);
  log(`Country alignments seeded: ${alignmentsSeeded}`);

  // Default strategic-sector designations per country.
  // Idempotent — upserts on (countryId, sectorType); safe to re-run.
  await seedStrategicSectors(db, log);

  // Region-derived seeders (military, estates, energy, infra, manpower,
  // resource capacity, political metrics) do NOT run here — see
  // `runRegionDerivedStage`. `runSeed` seeds only the US states bundle, so
  // anything that reads `states` for its roster would cover the US and nothing
  // else. Default TRUE keeps the standalone callers (`/api/seed`,
  // `scripts/seed.ts`) behaving as before; `seedAllCountryData` passes FALSE and
  // runs the stage once every country has regions.
  if (includeRegionDerived) {
    await runRegionDerivedStage(db, { preset, log, reset });
  }

  // Indexes
  await usersCollection<Document>(db)
    .createIndex({ email: 1 }, { unique: true })
    .catch(() => {});
  await usersCollection<Document>(db)
    .createIndex({ username: 1 }, { unique: true })
    .catch(() => {});
  // Non-unique: multiple characters per userId are allowed in test mode and for admins.
  // The application enforces limits via activeCharacterCount on the user document.
  await charactersCollection(db)
    .createIndex({ userId: 1 })
    .catch(() => {});
  await charactersCollection(db)
    .createIndex({ homeState: 1 })
    .catch(() => {});
  await statesCollection<Document>(db)
    .createIndex({ region: 1 })
    .catch(() => {});
  await statePartyOrgCollection<Document>(db)
    .createIndex({ stateId: 1 })
    .catch(() => {});
  log("Indexes ensured");

  return {
    seeded: true,
    message: `Seeded successfully: ${statesBundle.length} states, ${sortedParties.length} parties, ${statePartyOrg.length} state-party orgs, ${seededDemographicsCount} state demographics, state metrics (${preset}), and budget records.`,
  };
}

/**
 * Seeders reading `states` for their roster: must run once after all 24 countries'
 * regions exist (and after `reconcileStateGdpWithNationalSeeds` so GDP ordering holds).
 */
export async function runRegionDerivedStage(
  db: Db,
  options: { preset: string; log: (msg: string) => void; reset?: boolean }
): Promise<void> {
  const { preset, log, reset = false } = options;

  // Preset-aware for era gating; must follow the states seed.
  await seedStateResourceCapacity(db, reset, log, preset);
  await seedStateSectorSpecializations(db, reset, log);

  // Per-region political board for the playable + board-country set. Gated on
  // that roster rather than on region existence, so this stage must not change
  // its coverage — 188 rows across 18 countries on 1953-default.
  const { resolveWorldSeedYear } = await import("@/lib/era/context");
  const { seedPoliticalMetrics } = await import("./seedPoliticalMetrics");
  await seedPoliticalMetrics(db, false, log, await resolveWorldSeedYear(db, preset), preset);

  // Defense order-of-battle. Era-gated per country via `getBranches`, so a 1953
  // world gives DE nothing (its branches carry establishedYear 1955).
  await seedMilitaryUnits(db, preset);

  // Pin THIS world's upkeep denominators, from the code that just seeded it.
  //
  // Written unconditionally, not only when missing. `gameConfig` is manifest category
  // `reference` so teardown does not sweep it, and a pin left from the previous world
  // would otherwise hold this one to the old world's numbers, which is a worse version
  // of the bug the pin exists to fix. See `seedRosterUpkeepPin.ts`.
  await gameConfigCollection(db).updateOne(
    { _id: "default" },
    { $set: { seedRosterUpkeep: captureSeedRosterUpkeepPin(preset) } },
    { upsert: true }
  );
  clearSeedRosterUpkeepPinCache();

  // Replacement-manpower pool at 25% of each nation's ceiling. Population is
  // read from `states`; running earlier silently wrote zeros — which is why the
  // seeder defers a country rather than writing a zero row.
  await seedNationalManpower(db, log);

  // Cabinet estates per in-scope (country, seat). Only six countries have estate
  // seats, and all six already had their foreign-portfolio rows — the gain here
  // is region-sited estates, not new countries.
  await seedCabinetEstates(db);

  // Energy fleet + infrastructure pipeline per owning seat. Both are gated on a
  // per-country position map (six countries each), not on region existence.
  await seedEnergyPlants(db, preset);
  await seedInfraProjects(db, preset);

  // Historical nuclear programmes for the capable powers, era-aware by seed
  // year. Runs once here (the single post-regions stage every seed path
  // reaches). Reset drops the runtime collection first; ordinary re-seeds skip
  // countries whose doc already has adopted nodes, so live progress wins.
  const { resolveWorldSeedYear: resolveNuclearSeedYear } = await import("@/lib/era/context");
  const { seedNuclearPrograms } = await import("./seedNuclearPrograms");
  const nuclearYear = await resolveNuclearSeedYear(db, preset);
  const nuclear = await seedNuclearPrograms(db, { year: nuclearYear });
  log(
    `Seeded nuclear programmes (year ${nuclearYear}): seeded=[${nuclear.seeded.join(", ")}], skipped=[${nuclear.skipped.join(", ")}]`
  );
}
