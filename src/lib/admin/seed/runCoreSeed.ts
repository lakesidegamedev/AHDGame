import {
  MongoBulkWriteError,
  ObjectId,
  type AnyBulkWriteOperation,
  type Db,
  type Document,
} from "mongodb";
import { assertKnownSeedPreset, strictEraForPreset } from "@/lib/seeds/presetSelector";
import { selectStatesBundleForPreset } from "./seedStates";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import type { CharacterAchievement } from "@/lib/db/types/achievement";
import type { PoliticalParty } from "@/lib/db/types/party";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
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
import { STALE_PER_WORLD_GAME_CONFIG_UNSET, coreGameConfigUpdate } from "./coreGameConfigUpdate";

/**
 * What `runSeed`'s reset branch deletes, and how far.
 *
 * `runSeed` is the UNITED STATES pack. It seeds the US states bundle and US
 * reference data; every other country is seeded by its own `seedXX*` module,
 * each of which scopes its own reset with `deleteMany({ countryId: "XX" })`
 * (3-7 per country). So a global drop here is redundant on the bootstrap path —
 * and destructive on the two standalone ones.
 *
 * `POST /api/seed?reset=true` (SEED_SECRET, i.e. reachable from CI) and
 * `scripts/seed.ts --reset` call `runSeed` directly and never reach
 * `seedAllCountryData`. With a global drop those endpoints deleted 21
 * collections outright and re-seeded only the US: MEASURED at **1,995 documents
 * lost, `states` 24 countries -> 1**, with `statePartyOrg` 591 -> 100,
 * `politicalParties` 71 -> 2 and `politicalMetrics` 188 -> 51. Worse, the
 * region-keyed collections SURVIVED at full count (`congressionalDistricts` 435, `unions` 408), leaving them pointing at a
 * 51-row `states` — dangling references, not clean loss.
 *
 * Each entry below therefore says how it is scoped:
 *
 *  - `countryId` — `deleteMany({ countryId: "US" })`.
 *  - `stateIds`  — the collection keys on the region id in `_id`, so it is
 *                  scoped to the preset's US bundle.
 *  - `global`    — genuinely not country-scoped; the whole collection is
 *                  reference data `runSeed` owns and fully rebuilds.
 *
 * ⚠️ `gameConfig` is deliberately ABSENT and must stay absent. It is a singleton
 * whose ~113 fields are roughly ten seeded reference defaults and a hundred
 * pieces of live operational state — maintenance mode, the Discord webhook URLs,
 * and every admin feature gate (`marketSystemMode`,
 * `moneySupplyEnabled`, …). Dropping it re-seeded the ten and
 * silently discarded the hundred. Per-world markers are cleared explicitly via
 * {@link STALE_PER_WORLD_GAME_CONFIG_UNSET} instead.
 *
 * ⚠️ `stateRegistrationPool` is ALSO absent, for a different reason: `runSeed`
 * cannot rebuild it. Its only seeder, `seedRegistrationLanes`, lives in
 * `bootstrapGameWorld`. Dropping it here measured **51 -> 0** on the standalone
 * path with nothing to restore it. (The old drop-list comment claimed it was
 * "re-seeded below (seedRegistrationLanes / …)" — that function is not in this
 * file, and never was.) Scoping would not have helped: the US is who loses the
 * rows. Not dropping it is safe because the US region set is stable across
 * presets, so it cannot strand orphans the way a re-districted country would.
 */
/** `runSeed` is the US pack; every other country has its own seeder. */
const US_COUNTRY_ID = "US";

export type ResetDropScope = "countryId" | "stateIds" | "global";

const resetDropCollections = [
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
] as const satisfies ReadonlyArray<{ name: string; scope: ResetDropScope; note?: string }>;

export const RESET_DROP_COLLECTIONS: ReadonlyArray<{
  name: (typeof resetDropCollections)[number]["name"];
  scope: ResetDropScope;
  note?: string;
}> = resetDropCollections;

export {
  STALE_MARKET_MODE_STAMP_UNSET,
  STALE_PER_WORLD_GAME_CONFIG_UNSET,
} from "./coreGameConfigUpdate";

export type RunSeedOptions = {
  db: Db;
  reset?: boolean;
  /**
   * Reset-preset id (e.g. `"2019-default"`, `"1991-default"`). Selects the
   * presidential-margin baseline used to calibrate initial US state-party
   * caps + Org. REQUIRED: it used to default to `"2019-default"`, so a caller
   * that omitted it silently seeded a modern world over a historical one.
   */
  preset: string;
  /**
   * Run the seeders that read `states` for their roster (see
   * {@link runRegionDerivedStage}). Default TRUE so the standalone callers keep
   * their existing contract.
   *
   * `seedAllCountryData` passes FALSE: `runSeed` seeds only the US bundle, and
   * the other 23 countries' regions arrive after it returns, so running the
   * stage here covered the US and nothing else — MEASURED as militaryUnits 13
   * docs across 1 country on a world with 226 states across 24.
   */
  includeRegionDerived?: boolean;
  /**
   * Seed the US budget bundle (federal budget, US enacted laws, US state
   * budgets, the US country-owned corporation, formula grants). Default TRUE so
   * `POST /api/seed` and `scripts/seed.ts` — which never reach
   * `bootstrapGameWorld` — keep rebuilding it.
   *
   * `seedAllCountryData` passes FALSE. `bootstrapGameWorld` calls `seedBudgets`
   * again as the US member of its per-country budget block, AFTER the
   * `commandEconomyEnabled` gate write those seeders read, so on that path this
   * call was a complete duplicate: same preset, same reset flag, and the late
   * call is the last word on every collection it touches.
   *
   * Safe because NOTHING between the two calls reads US budget data — checked
   * across `federalBudget`, `stateBudgets`, `formulaGrants` and US
   * `enactedLaws`. The in-window seeders (the UK/JP/DE/BR packs, the
   * Warsaw-Pact block) scope every budget write to their own `countryId`, and
   * the diagnostic, sovereign-bond and fiscal-year readers all run later.
   *
   * ⚠️ The already-seeded gate near the top of `runSeed` reads all three budget
   * collections. It is unaffected: it runs before either call and reports the
   * PREVIOUS run's state, which the late call still populates.
   */
  includeBudgets?: boolean;
  log?: (msg: string) => void;
};

const GRANT_BATCH_SIZE = 100;

export async function getMissingCoreSeedCollections(db: Db, preset: string): Promise<string[]> {
  const stateIds = selectStatesBundleForPreset(preset).map(({ _id }) => _id);
  const stateFilter = { _id: { $in: stateIds }, countryId: US_COUNTRY_ID } as const;
  const idOnly = { projection: { _id: 1 } };
  const programIds = formulaGrants.map(({ programId }) => programId);
  const [states, federalBudget, stateBudgets, programs, config] = await Promise.all([
    statesCollection(db).find(stateFilter, idOnly).toArray(),
    federalBudgetCollection(db).findOne({ _id: "federal", countryId: US_COUNTRY_ID }, idOnly),
    stateBudgetsCollection(db).find(stateFilter, idOnly).toArray(),
    formulaGrantsCollection(db).distinct("programId", { programId: { $in: programIds } }),
    gameConfigCollection(db).findOne({ _id: "default" }, idOnly),
  ]);
  const missing: string[] = [];
  if (states.length !== stateIds.length) missing.push("states");
  if (!federalBudget) missing.push("federalBudget");
  if (stateBudgets.length !== stateIds.length) missing.push("stateBudgets");
  if (programs.length !== programIds.length) missing.push("formulaGrants");
  if (!config) missing.push("gameConfig");
  return missing;
}

function isDuplicateGrantError(error: unknown): boolean {
  if (error == null || typeof error !== "object" || !("code" in error) || error.code !== 11000)
    return false;
  return (
    !(error instanceof MongoBulkWriteError) ||
    (!error.err &&
      !error.result.getWriteConcernError() &&
      error.result.getWriteErrors().every(({ code }) => code === 11000))
  );
}

export async function backfillAdminAchievementGrants(db: Db): Promise<number> {
  const grants = characterAchievementsCollection(db);
  let batch: AnyBulkWriteOperation<CharacterAchievement>[] = [];
  const earnedAt = new Date();
  let inserted = 0;
  let indexEnsured = false;
  const flush = async () => {
    if (!indexEnsured) {
      await grants.createIndex({ characterId: 1, achievementId: 1 }, { unique: true });
      indexEnsured = true;
    }
    try {
      inserted += (await grants.bulkWrite(batch, { ordered: false })).upsertedCount;
    } catch (error) {
      if (!isDuplicateGrantError(error)) throw error;
      if (error instanceof MongoBulkWriteError) inserted += error.result.upsertedCount;
    }
    batch = [];
  };
  const adminUsers = usersCollection(db).find(
    { $or: [{ isAdmin: true }, { role: "admin" }] },
    { projection: { _id: 1 }, batchSize: GRANT_BATCH_SIZE }
  );
  for await (const user of adminUsers) {
    const characters = charactersCollection(db).find(
      { userId: user._id },
      { projection: { _id: 1 }, batchSize: GRANT_BATCH_SIZE }
    );
    for await (const character of characters) {
      const definitions = achievementsCollection(db).find(
        {},
        { projection: { _id: 1 }, batchSize: GRANT_BATCH_SIZE }
      );
      for await (const definition of definitions) {
        const filter = { characterId: character._id, achievementId: definition._id };
        batch.push({
          updateOne: {
            filter,
            update: { $set: { userId: user._id }, $setOnInsert: { earnedAt } },
            upsert: true,
          },
        });
        if (batch.length === GRANT_BATCH_SIZE) await flush();
      }
    }
  }
  if (batch.length > 0) await flush();
  return inserted;
}

export async function runStartupSeed({
  db,
  preset,
  log = console.log,
}: Pick<RunSeedOptions, "db" | "preset" | "log">): Promise<{ seeded: boolean; message: string }> {
  const missing = await getMissingCoreSeedCollections(db, preset);
  if (missing.length === 0) return { seeded: false, message: `Core seed is ready (${preset}).` };
  log(`Repairing missing core seed data for ${preset}: ${missing.join(", ")}`);
  const result = await seedCore({ db, preset, log }, true);
  const remaining = await getMissingCoreSeedCollections(db, preset);
  if (remaining.length > 0)
    throw new Error(`Core seed is incomplete for ${preset}: ${remaining.join(", ")}`);
  return result;
}

/** US reference data seed used by the CLI, admin API, and world bootstrap. */
export async function runSeed(
  options: RunSeedOptions
): Promise<{ seeded: boolean; message: string }> {
  return seedCore(options, false);
}

async function seedCore(
  options: RunSeedOptions,
  startupRepair: boolean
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

  const achievements = achievementsCollection(db);
  if (!(await achievements.findOne({}, { projection: { _id: 1 } }))) {
    const { getAchievementDocsForSeed } = await import("@/lib/seeds/achievements");
    const achievementDocs = getAchievementDocsForSeed();
    await achievements.createIndex({ slug: 1 }, { unique: true });
    const grants = characterAchievementsCollection(db);
    await grants.createIndex({ characterId: 1, achievementId: 1 }, { unique: true });
    await grants.createIndex({ achievementId: 1 });
    await achievements.insertMany(achievementDocs);
    log(`Seeded ${achievementDocs.length} achievements`);
  }
  const inserted = await backfillAdminAchievementGrants(db);
  if (inserted > 0) log(`Granted ${inserted} achievements to admin characters`);

  if (!reset && !startupRepair) {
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

  const { gameConfig } = await import("@/lib/seeds/reference/gameConfig");
  const { statePopulationUpdate } = await import("./rules/statePopulationUpdate");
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
    const { resetPartyCounters } = await import("@/lib/db/sequentialId");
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

  const { policies } = await import("@/lib/seeds/reference/policies");
  // Policies
  for (const policy of policies) {
    await policiesCollection(db).updateOne({ _id: policy._id }, { $set: policy }, { upsert: true });
  }
  log(`Seeded ${policies.length} policies`);

  const is1991 = preset === "1991-default";
  const { seedDemographics } = await import("./seedDemographics");
  const era = strictEraForPreset(preset);
  const seededDemographicsCount = await seedDemographics(db, reset, log, preset);

  // Game config — persist seedYear so landing/login can read the active era
  // without a separate admin step. era is already in scope from strictEraForPreset(preset).
  //
  // D14 PROTECTION — on a NON-reset seed, `marketSystemMode` is deliberately
  // excluded from the `$set` and moved to `$setOnInsert`.
  //
  // The reference config is stamped over the live gameConfig with `$set` on
  // every core seed, and a core seed is NOT always a world reset: a seed run
  // WITHOUT reset — a preset top-up, a partial re-seed, any of the admin seed
  // steps that route through here — updates the existing doc in place. Under
  // the old blanket `$set` that silently rolled a world's market tier back to
  // the reference default and wiped the who/when/which-turn stamps with it.
  //
  // For every other tier that was a shrug. For `plants` it is not: the tier is
  // not a display toggle, it is an economy identity. Dropping a soaking world
  // from plants to capital mid-flight hands capital mode a plants-derived
  // nameplate to resume compounding from — the exact silent rebase that
  // `legacyRevenueShadow` and the D13 restore script exist to prevent — except
  // here it happens with no operator in the loop, no dry-run, and no adminLog
  // entry naming a human. A tier change must be an explicit act through the
  // admin route (which stamps `marketSystemModeUpdatedBy/At/Turn`), never a
  // side effect of a seed.
  //
  // A RESET is the exception to that exception. `gameConfig` is not dropped
  // (see RESET_DROP_COLLECTIONS), so under `$setOnInsert` alone the document
  // always already exists and every reset world inherits the DEAD world's tier
  // — permanently, because the next reset inherits it again. That is how prod
  // came back from a fresh 1953 reset still on "ledger" two raises of the
  // reference default later. A reset world has no economy to migrate and no
  // operator intent to protect, so it takes the reference tier, and the stamps
  // naming whoever chose the old world's tier go with it.
  const seedYear = parseInt(era, 10);
  await gameConfigCollection(db).updateOne(
    { _id: gameConfig._id },
    coreGameConfigUpdate(reset, seedYear),
    { upsert: true }
  );
  log("Seeded game config");

  const { politicalParties } = await import("@/lib/seeds/reference/politicalParties");
  const { isPartyValidForPreset } = await import("@/lib/seeds/ensureDefaultParties");
  const { resolveSeedPartyTier } = await import("@/lib/seeds/defaultPartyTiers");
  const { getNextSequentialId } = await import("@/lib/db/sequentialId");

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

  const { generateStatePartyOrg } = await import("@/lib/countries/us/data/usStatePartyOrg");
  const statePartyOrg = generateStatePartyOrg(preset);
  // State party org
  for (const org of statePartyOrg) {
    await statePartyOrgCollection(db).updateOne(
      { _id: org._id },
      { $set: { ...org, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
  }
  log(`Seeded ${statePartyOrg.length} state party org entries`);
  const { ensureUSMinorPartyOrgs } = await import("@/lib/countries/us/seedMinorPartyOrgs");
  await ensureUSMinorPartyOrgs(db, preset);

  // Congressional districts (US House redistricting model). Seeded after states
  // + parties + state-party-org so apportionment (state.houseDistricts) and
  // registration pools are available. Idempotent; cosmetic until the
  // redistrictingEnabled flag is turned on.
  const { seedCongressionalDistricts } = await import("@/lib/redistricting/seedDistricts");
  const districtResult = await seedCongressionalDistricts(db, { now, log, preset });
  log(`Seeded ${districtResult.seeded} congressional districts`);

  // State metrics — preset-aware. 2019-era uses the modern dataset; 1991-era
  // uses `stateMetrics1991` (derived via `applyEra1991Adjustments`).
  // `reset: false` here — `runCoreSeed` already dropped `stateMetrics` above
  // in the RESET branch, so `seedRegionMetrics`'s own drop would double up.
  const { seedRegionMetrics } = await import("./seedRegionMetrics");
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
  const { stateBaselines } = await import("@/lib/countries/us/data/usStateBaselines");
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
  const { legislationTypes } = await import("@/lib/seeds/reference/legislationTypes");
  const { adminLegislationTypes } = await import("@/lib/seeds/reference/legislationTypes.admin");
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
    const { seedBudgets } = await import("./seedBudgets");
    await seedBudgets(db, reset, log, preset);
  }

  // International organizations: founding members + vacant leadership rows.
  // Pass preset so era-gated membership is correct (e.g. DE not in NATO pre-1955).
  const { seedInternationalOrganizations } = await import("./seedInternationalOrganizations");
  await seedInternationalOrganizations(db, log, preset);

  // Era trade walls (1953 only): the iron curtain as durable embargo lanes,
  // consumed by the trade graph and the partitioned clearing books. No-op on
  // modern presets. Runs after orgs so COMECON/NATO memberships exist first.
  const { seedTradeLanes } = await import("./seedTradeLanes");
  await seedTradeLanes(db, log, preset);

  // Opening alignments between the era's blocs, for the countries this preset
  // contains. Idempotent: an existing row is never clobbered.
  const { seedCountryAlignments } = await import("@/lib/alignment/seedAlignment");
  const { COUNTRY_ORDER } = await import("@/lib/constants/countries");
  const { getPresetById } = await import("@/lib/seats/rules/historicalSeats");
  const alignmentCountries = getPresetById(preset)?.countries ?? COUNTRY_ORDER;
  const alignmentsSeeded = await seedCountryAlignments(db, preset, alignmentCountries);
  log(`Country alignments seeded: ${alignmentsSeeded}`);

  // Default strategic-sector designations per country.
  // Idempotent — upserts on (countryId, sectorType); safe to re-run.
  const { seedStrategicSectors } = await import("./seedStrategicSectors");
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
 * The seeders that read the `states` collection to decide what to create.
 *
 * They must not run until EVERY country has its regions. `runSeed` seeds only
 * the US states bundle; the other 23 countries arrive later, from
 * `seedAllCountryData`'s per-country packs and the Warsaw-Pact block. Called
 * from inside `runSeed`, four of these therefore produced a US-only world —
 * MEASURED on a fresh 1953 bootstrap with 226 states across 24 countries:
 *
 *     militaryUnits    13 docs /  1 country
 *     energyPlants      7 docs /  1 country
 *     infraProjects     5 docs /  1 country
 *     cabinetEstates   65 docs /  6 countries (partial)
 *
 * The four that were noticed grew catch-up re-runs instead — `runSeed` +
 * `bootstrapGameWorld` + a bloc-specific pass — so `seedStateResourceCapacity`
 * ran three times per bootstrap to reach the coverage one correctly-placed call
 * gives. The four that were NOT noticed grew a `scripts/backfill-*.ts` each.
 * Both are gone now: one call site, after every region exists.
 *
 * ⚠️ Runs AFTER `reconcileStateGdpWithNationalSeeds`. None of these eight reads
 * `state.gdp` (checked), so the barrier is not a correctness requirement for
 * them — but sitting after it means they can never be the reason a future
 * gdp-reading seeder is placed too early.
 */
export async function runRegionDerivedStage(
  db: Db,
  options: { preset: string; log: (msg: string) => void; reset?: boolean }
): Promise<void> {
  const { preset, log, reset = false } = options;

  // Preset-aware for era gating; must follow the states seed.
  const { seedStateResourceCapacity } = await import("./seedStateResourceCapacity");
  await seedStateResourceCapacity(db, reset, log, preset);
  const { seedStateSectorSpecializations } = await import("./seedStateSectorSpecializations");
  await seedStateSectorSpecializations(db, reset, log);

  // Per-region political board for the playable + board-country set. Gated on
  // that roster rather than on region existence, so this stage must not change
  // its coverage — 188 rows across 18 countries on 1953-default.
  const { resolveWorldSeedYear } = await import("@/lib/era/context");
  const { seedPoliticalMetrics } = await import("./seedPoliticalMetrics");
  await seedPoliticalMetrics(db, false, log, await resolveWorldSeedYear(db, preset), preset);

  // Defense order-of-battle. Era-gated per country via `getBranches`, so a 1953
  // world gives DE nothing (its branches carry establishedYear 1955).
  const { seedMilitaryUnits } = await import("./seedMilitaryUnits");
  await seedMilitaryUnits(db, preset);

  // Pin THIS world's upkeep denominators, from the code that just seeded it.
  //
  // Written unconditionally, not only when missing. `gameConfig` is manifest category
  // `reference` so teardown does not sweep it, and a pin left from the previous world
  // would otherwise hold this one to the old world's numbers, which is a worse version
  // of the bug the pin exists to fix. See `seedRosterUpkeepPin.ts`.
  const { captureSeedRosterUpkeepPin, clearSeedRosterUpkeepPinCache } =
    await import("@/lib/military/seedRosterUpkeepPin");
  await gameConfigCollection(db).updateOne(
    { _id: "default" },
    { $set: { seedRosterUpkeep: captureSeedRosterUpkeepPin(preset) } },
    { upsert: true }
  );
  clearSeedRosterUpkeepPinCache();

  // Replacement-manpower pool at 25% of each nation's ceiling. Population is
  // read from `states`; running earlier silently wrote zeros — which is why the
  // seeder defers a country rather than writing a zero row.
  const { seedNationalManpower } = await import("./seedNationalManpower");
  await seedNationalManpower(db, log);

  // Cabinet estates per in-scope (country, seat). Only six countries have estate
  // seats, and all six already had their foreign-portfolio rows — the gain here
  // is region-sited estates, not new countries.
  const { seedCabinetEstates } = await import("./seedCabinetEstates");
  await seedCabinetEstates(db);

  // Energy fleet + infrastructure pipeline per owning seat. Both are gated on a
  // per-country position map (six countries each), not on region existence.
  const { seedEnergyPlants } = await import("./seedEnergyPlants");
  await seedEnergyPlants(db, preset);
  const { seedInfraProjects } = await import("./seedInfraProjects");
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
