/**
 * Contract tests for `runSeed`'s reset branch — specifically what it is allowed
 * to destroy.
 *
 * These pin a constant rather than driving `runSeed` against a mock database:
 * the function reaches `getDb()` through `loadEraFullOverride`, so it cannot
 * run without a live connection. The
 * constant is the whole contract, and it is the thing that regresses.
 */
import fs from "fs";
import path from "path";
import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  RESET_DROP_COLLECTIONS,
  STALE_MARKET_MODE_STAMP_UNSET,
  STALE_PER_WORLD_GAME_CONFIG_UNSET,
  runSeed,
  runStartupSeed,
  getMissingCoreSeedCollections,
  backfillAdminAchievementGrants,
} from "@/lib/admin/seed/runCoreSeed";
import { coreGameConfigUpdate } from "./coreGameConfigUpdate";
import { gameConfig as referenceGameConfig } from "@/lib/seeds/reference/gameConfig";
import { selectStatesBundleForPreset } from "./seedStates";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

describe("hosted startup core seed", () => {
  const preset = "1953-default";

  function setup() {
    const { db, memory } = createTransactionalMemoryDb();
    const states = selectStatesBundleForPreset(preset).map(({ _id, countryId }) => ({
      _id,
      countryId,
    }));
    memory.seed("states", states);
    memory.seed("federalBudget", [{ _id: "federal", countryId: "US" }]);
    memory.seed("stateBudgets", states);
    memory.seed(
      "formulaGrants",
      formulaGrants.map(({ programId }) => ({ programId }))
    );
    memory.seed("gameConfig", [{ _id: "default" }]);
    return { db, memory };
  }

  it("reports all missing essentials on an empty database", async () => {
    const { db } = createTransactionalMemoryDb();
    expect(await getMissingCoreSeedCollections(db, preset)).toEqual([
      "states",
      "federalBudget",
      "stateBudgets",
      "formulaGrants",
      "gameConfig",
    ]);
  });

  it("detects partial US data even when other rows make every collection nonempty", async () => {
    const { db, memory } = setup();
    const missingStateId = selectStatesBundleForPreset(preset)[0]._id;
    await memory.collection("states").deleteMany({ _id: missingStateId });
    await memory.collection("stateBudgets").deleteMany({ _id: missingStateId });
    await memory.collection("federalBudget").deleteMany({ _id: "federal" });
    memory.seed("federalBudget", [{ _id: "uk", countryId: "UK" }]);
    await memory.collection("formulaGrants").deleteMany({ programId: formulaGrants[0].programId });
    expect(await getMissingCoreSeedCollections(db, preset)).toEqual([
      "states",
      "federalBudget",
      "stateBudgets",
      "formulaGrants",
    ]);
  });

  it("skips seed and achievement work when all preset essentials exist", async () => {
    const { db, memory } = setup();
    const read = vi.spyOn(memory.collection("achievements"), "findOne");
    const write = vi.spyOn(memory.collection("states"), "updateOne");
    await expect(runStartupSeed({ db, preset })).resolves.toMatchObject({ seeded: false });
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("starts repair on a partial world even though the manual seed gate sees data", async () => {
    const { db, memory } = setup();
    await memory.collection("stateBudgets").deleteMany({
      _id: selectStatesBundleForPreset(preset)[0]._id,
    });
    const error = new Error("state seed stopped at first write");
    vi.spyOn(memory.collection("states"), "updateOne").mockRejectedValue(error);
    await expect(runStartupSeed({ db, preset, log: () => {} })).rejects.toBe(error);
  });

  it("propagates readiness storage failures without starting a repair", async () => {
    const { db, memory } = setup();
    const error = new Error("read failed");
    vi.spyOn(memory.collection("federalBudget"), "findOne").mockRejectedValue(error);
    const write = vi.spyOn(memory.collection("states"), "updateOne");
    await expect(runStartupSeed({ db, preset })).rejects.toBe(error);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("admin achievement grants", () => {
  function setup() {
    const { db, memory } = createTransactionalMemoryDb();
    const userId = new ObjectId();
    const characterId = new ObjectId();
    const achievementId = new ObjectId();
    memory.seed("users", [{ _id: userId, role: "admin", passwordHash: "fixture" }]);
    memory.seed("characters", [{ _id: characterId, userId }]);
    memory.seed("achievements", [{ _id: achievementId, slug: "fixture" }]);
    return { db, memory, userId, characterId, achievementId };
  }

  it("projects grant inputs and fills missing grants without duplicating existing ones", async () => {
    const { db, memory, userId, characterId, achievementId } = setup();
    const users = vi.spyOn(memory.collection("users"), "find");
    const characters = vi.spyOn(memory.collection("characters"), "find");
    const achievements = vi.spyOn(memory.collection("achievements"), "find");
    const grants = memory.collection("characterAchievements");
    await backfillAdminAchievementGrants(db);
    await backfillAdminAchievementGrants(db);
    expect(grants.docs).toHaveLength(1);
    expect(grants.docs[0]).toMatchObject({ userId, characterId, achievementId });
    expect(users.mock.calls[0][1]?.projection).toEqual({ _id: 1 });
    expect(characters.mock.calls[0][1]?.projection).toEqual({ _id: 1 });
    expect(achievements.mock.calls[0][1]?.projection).toEqual({ _id: 1 });
  });

  it("writes projected grants in bounded batches", async () => {
    const { db, memory } = setup();
    await memory.collection("achievements").deleteMany({});
    memory.seed(
      "achievements",
      Array.from({ length: 205 }, (_, i) => ({ _id: new ObjectId(), slug: `fixture-${i}` }))
    );
    const write = vi.spyOn(memory.collection("characterAchievements"), "bulkWrite");
    await expect(backfillAdminAchievementGrants(db)).resolves.toBe(205);
    expect(write.mock.calls.map(([batch]) => batch.length)).toEqual([100, 100, 5]);
  });

  it("ignores duplicate-key races and propagates other write errors", async () => {
    const { db, memory } = setup();
    const stored = memory.collection("characterAchievements");
    const denied = Object.assign(new Error("grant write denied"), { code: 13 });
    vi.spyOn(stored, "bulkWrite")
      .mockRejectedValueOnce(Object.assign(new Error("duplicate key"), { code: 11000 }))
      .mockRejectedValueOnce(denied);
    await expect(backfillAdminAchievementGrants(db)).resolves.toBe(0);
    await expect(backfillAdminAchievementGrants(db)).rejects.toBe(denied);
  });
});

describe("runSeed reset drops", () => {
  it("does not drop gameConfig, which holds operational state no seeder restores", () => {
    // `gameConfig` is a singleton whose ~113 fields are ~10 seeded reference
    // defaults and ~100 pieces of live operational state: maintenance mode, the
    // Discord webhook URLs, every admin feature gate
    // (marketSystemMode, moneySupplyEnabled, …). Dropping it
    // re-seeds the ten and silently discards the hundred — nothing anywhere
    // restores them, and `DEFAULT_GAME_STATE_FLAGS` covers `gameState`, not this
    // collection.
    //
    // Two concrete consequences of the old behaviour:
    //   - `POST /api/seed?reset=true` unsealed a site an admin had put into
    //     maintenance, and disconnected the Discord integration.
    //   - `resetAndBootstrapGameWorld` seals the world as step 0; that seal has
    //     to survive the seeders, or the reset unseals itself halfway through.
    //
    // The upsert that follows the drop list `$set`s every seeded field anyway,
    // so the drop was never load-bearing for the reference half.
    expect(RESET_DROP_COLLECTIONS.map((e) => e.name)).not.toContain("gameConfig");
  });

  it("clears the per-world market-guard markers instead of dropping the doc", () => {
    // The one thing the drop did buy: clearing per-world runtime markers that
    // the turn engine stamps onto gameConfig (src/lib/market/launchGuard.ts).
    // Same shape as STALE_PROGRESS_GAME_STATE_UNSET on gameState — an explicit
    // $unset list beats a blanket drop.
    expect(Object.keys(STALE_PER_WORLD_GAME_CONFIG_UNSET)).toEqual(
      expect.arrayContaining([
        "marketGuardReferenceFundamentalMcap",
        "marketGuardReferenceMcap",
        "marketGuardReferenceTurn",
        "marketGuardTrippedAt",
        // Old-world turn stamps found on a live world reset at turn 1329.
        "retailDemandTransitionStartTurn",
        "retailDemandTransitionTurns",
        "commodityNominalPriceIndex",
        "commodityNominalPriceIndexTurn",
        // Era baseline tech mode: absent means off, which is what a fresh world needs.
        "legacyTechMode",
      ])
    );
  });

  it("keeps the market-guard configuration knobs, which are not per-world state", () => {
    // `marketGuardEnabled` / `DropPct` / `GraceTurns` are admin configuration
    // and must survive a reset like every other feature gate. Only the stamped
    // reference values are per-world.
    for (const configKey of ["marketGuardEnabled", "marketGuardDropPct", "marketGuardGraceTurns"]) {
      expect(STALE_PER_WORLD_GAME_CONFIG_UNSET).not.toHaveProperty(configKey);
    }
  });

  it("still drops the region-keyed reference collections a preset switch would strand", () => {
    // Guards against over-correcting the fix above into "drop nothing".
    for (const name of ["states", "stateDemographics", "macroMetrics", "politicalMetrics"]) {
      expect(RESET_DROP_COLLECTIONS.map((e) => e.name)).toContain(name);
    }
  });
});

describe("runSeed reset cleanup failures", () => {
  function makeDb(options: { failDelete?: string; failGameConfigUnset?: boolean }): {
    db: Db;
    seedUpserts: string[];
  } {
    const seedUpserts: string[] = [];
    const db = {
      collection(name: string) {
        return {
          findOne: async () => (name === "achievements" ? { _id: new ObjectId() } : null),
          find: () => [],
          deleteMany: async () => {
            if (name === options.failDelete) throw new Error(`delete failed: ${name}`);
            return { deletedCount: 1 };
          },
          updateOne: async () => {
            if (name === "gameConfig" && options.failGameConfigUnset) {
              throw new Error("gameConfig unset failed");
            }
            seedUpserts.push(name);
            return { acknowledged: true };
          },
        };
      },
    } as unknown as Db;
    return { db, seedUpserts };
  }

  it("aborts after a required scoped delete fails, before seed upserts or success logging", async () => {
    const { db, seedUpserts } = makeDb({ failDelete: "states" });
    const logs: string[] = [];

    await expect(
      runSeed({ db, reset: true, preset: "1991-default", log: (message) => logs.push(message) })
    ).rejects.toThrow("RESET cleanup failed while clearing states");

    expect(seedUpserts).toEqual([]);
    expect(logs.some((message) => message.startsWith("RESET mode: cleared"))).toBe(false);
  });

  it("aborts when clearing per-world gameConfig markers fails, before seed upserts or success logging", async () => {
    const { db, seedUpserts } = makeDb({ failGameConfigUnset: true });
    const logs: string[] = [];

    await expect(
      runSeed({ db, reset: true, preset: "1991-default", log: (message) => logs.push(message) })
    ).rejects.toThrow("RESET cleanup failed while clearing per-world gameConfig markers");

    expect(seedUpserts).toEqual([]);
    expect(logs.some((message) => message.startsWith("RESET mode: cleared"))).toBe(false);
  });
});

describe("reset adopts the reference market tier", () => {
  // The pair of decisions in this describe block are load-bearing together and
  // were, for a while, silently contradictory: `gameConfig` is never dropped
  // (see above) AND `marketSystemMode` was only ever written by `$setOnInsert`.
  // The document therefore always already existed, the insert branch never
  // fired after the very first world this database ever had, and every reset
  // world inherited its predecessor's tier — permanently, because the next
  // reset inherited it again. Observed on prod: a fresh 1953 world sitting on
  // "ledger" two raises of the reference default later.
  it("writes market and campaign modes on reset, preserving them during top-ups", () => {
    const reset = coreGameConfigUpdate(true, 1991);
    const topUp = coreGameConfigUpdate(false, 1991);
    expect(reset.$set?.marketSystemMode).toBe(referenceGameConfig.marketSystemMode);
    expect(reset.$set?.campaignEraPriceLevelEnabled).toBe(true);
    expect(topUp.$set).not.toHaveProperty("marketSystemMode");
    expect(topUp.$set).not.toHaveProperty("campaignEraPriceLevelEnabled");
    expect(topUp.$setOnInsert).toMatchObject({
      marketSystemMode: referenceGameConfig.marketSystemMode,
      campaignEraPriceLevelEnabled: true,
      privateBankingEnabled: true,
      bankPropTradingEnabled: true,
      treasuryCashLedgerEnabled: true,
    });
    // A top-up never writes a gate on a running world, in either direction.
    expect(topUp.$set).not.toHaveProperty("treasuryCashLedgerEnabled");
    expect(topUp.$set).not.toHaveProperty("adminRegistrationEnabled");
    expect(reset.$set?.treasuryCashLedgerEnabled).toBe(true);
  });

  it("clears the provenance stamps naming whoever set the previous world's tier", () => {
    expect(Object.keys(STALE_MARKET_MODE_STAMP_UNSET).sort()).toEqual([
      "marketSystemModeUpdatedAt",
      "marketSystemModeUpdatedBy",
      "marketSystemModeUpdatedTurn",
    ]);
  });

  it("has a reference tier for the reset branch to adopt", () => {
    expect(referenceGameConfig.marketSystemMode).toBeTruthy();
  });
});

describe("gameConfig write ordering", () => {
  // A source-order assertion rather than a behavioural one: `seedAllCountryData`
  // is a sibling export in the same module as `bootstrapGameWorld`, so it cannot
  // be mocked out from under it, and driving the real orchestrator needs a live
  // database. The invariant is narrow and mechanical enough that reading the
  // file is a fair proxy — and it is the ordering, not the values, that broke.
  it("bootstrapGameWorld sets the command-economy era gate AFTER seedAllCountryData", () => {
    // `runSeed` re-seeds gameConfig from the static reference object, which
    // hardcodes `commandEconomyEnabled: true`. Written before the seed, the era
    // gate is silently overwritten and a 1991/2019 world runs with a command
    // economy switched on. Measured before the fix on a 1953 reset as
    // `commandEconomyEnabled: true` with `commandEconomyEnabledBy: undefined` —
    // the two are written together, so a missing `By` proves the surviving
    // value came from the seed object. Measured after, on 1991: `false` /
    // `"system:bootstrap"`.
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/admin/bootstrapGameWorld.ts"),
      "utf8"
    );
    const seedCall = src.indexOf("await seedAllCountryData(");
    const gateWrite = src.indexOf('commandEconomyEnabledBy: "system:bootstrap"');
    expect(seedCall).toBeGreaterThan(-1);
    expect(gateWrite).toBeGreaterThan(-1);
    expect(gateWrite).toBeGreaterThan(seedCall);
  });
});

describe("region-derived catch-up coverage", () => {
  // Superseded by "region-derived stage placement" below: `seedNationalManpower`
  // no longer needs a bloc-specific catch-up because it runs from
  // `runRegionDerivedStage`, which is ordered after the Warsaw-Pact block. The
  // invariant it protected — the bloc six MUST end up with manpower pools — is
  // kept here against the measured number, since that is the thing that
  // regressed (24 -> 18) when the ordering was wrong.
  it("the bloc six are the reason the stage is ordered where it is", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/admin/seedCountryData.ts"),
      "utf8"
    );
    // Documented, so the next person to move this call knows what it costs.
    expect(src).toContain("runRegionDerivedStage");
    expect(src).toMatch(/Warsaw[- ]Pact/);
  });
});

describe("region-derived stage placement", () => {
  // The four seeders nobody added a catch-up for produced a US-only world:
  // MEASURED on a fresh 1953 bootstrap with 226 states across 24 countries as
  // militaryUnits 13/1, energyPlants 7/1, infraProjects 5/1, cabinetEstates
  // 65/6. `runSeed` seeds only the US states bundle and then called them, and
  // each reads `states` for its roster.
  const bootstrapSrc = () =>
    fs.readFileSync(path.resolve(process.cwd(), "src/lib/admin/seedCountryData.ts"), "utf8");
  const coreSrc = () =>
    fs.readFileSync(path.resolve(process.cwd(), "src/lib/admin/seed/runCoreSeed.ts"), "utf8");

  it("runSeed does not call the region-derived seeders directly", () => {
    // They belong to runRegionDerivedStage, which runSeed invokes only behind
    // `includeRegionDerived` — the flag `seedAllCountryData` turns off.
    const src = coreSrc();
    const body = src.slice(
      src.indexOf("export async function runSeed"),
      src.indexOf("export async function runRegionDerivedStage")
    );
    for (const seeder of [
      "seedMilitaryUnits(",
      "seedCabinetEstates(",
      "seedEnergyPlants(",
      "seedInfraProjects(",
      "seedNationalManpower(",
    ]) {
      expect(
        body,
        `${seeder} must live in runRegionDerivedStage, not runSeed's body`
      ).not.toContain(`await ${seeder}`);
    }
  });

  it("seedAllCountryData runs the stage AFTER the Warsaw-Pact countries are seeded", () => {
    // The bloc six are the last countries to get regions. A stage that runs
    // before them repeats the original bug for exactly those six — which is how
    // nationalManpower measured 18/24 during the A3 refactor.
    const src = bootstrapSrc();
    const bloc = src.indexOf("await seedEasternBlocStatePartyOrg(");
    const stage = src.indexOf('run.step("build", "runRegionDerivedStage"');
    expect(bloc).toBeGreaterThan(-1);
    expect(stage).toBeGreaterThan(bloc);
  });

  it("the stage runs after the GDP reconcile barrier", () => {
    const src = bootstrapSrc();
    const reconcile = src.indexOf("await reconcileStateGdpWithNationalSeeds(");
    const stage = src.indexOf('run.step("build", "runRegionDerivedStage"');
    expect(stage).toBeGreaterThan(reconcile);
  });

  it("no catch-up re-runs survive in bootstrapGameWorld", () => {
    // Four of these existed only to paper over the misplaced stage;
    // seedStateResourceCapacity ran three times per bootstrap to reach the
    // coverage one correctly-placed call gives.
    const src = bootstrapSrc();
    for (const seeder of [
      "seedStateResourceCapacity(",
      "seedStateSectorSpecializations(",
      "seedNationalManpower(",
    ]) {
      expect(
        src,
        `${seeder} catch-up should be gone — runRegionDerivedStage owns it`
      ).not.toContain(`await ${seeder}`);
    }
  });
});

describe("reset drop scoping", () => {
  const byName = Object.fromEntries(RESET_DROP_COLLECTIONS.map((e) => [e.name, e]));

  it("scopes every country-keyed collection instead of dropping it whole", () => {
    // A global drop here deleted 1,995 documents on `POST /api/seed?reset=true`
    // and `scripts/seed/seed.ts --reset`, taking `states` from 24 countries to 1 —
    // because `runSeed` is the US pack and re-seeds only the US. Every other
    // country is seeded by its own module, each of which already scopes its own
    // reset with deleteMany({ countryId }).
    for (const name of [
      "states",
      "stateDemographics",
      "demographicDefaults",
      "politicalParties",
      "statePartyOrg",
      "politicalMetrics",
      "macroMetrics",
      "federalBudget",
      "stateBudgets",
      "stateResourceCapacity",
      "congressionalDistricts",
      "stateSectorSpecializations",
    ]) {
      expect(byName[name], `${name} missing from the drop list`).toBeDefined();
      expect(byName[name].scope, `${name} must be scoped by countryId`).toBe("countryId");
    }
  });

  it("scopes the region-id-keyed collections by the preset's US bundle", () => {
    // These key on the region id in `_id` and carry no countryId, so a
    // countryId filter would silently match nothing and delete nothing.
    for (const name of ["stateBaselines", "stateMetricBaselines", "stateMetrics"]) {
      expect(byName[name].scope).toBe("stateIds");
    }
  });

  it("does not drop stateRegistrationPool, which runSeed cannot rebuild", () => {
    // Its only seeder, `seedRegistrationLanes`, is in bootstrapGameWorld.
    // Measured 51 -> 0 on the standalone path, with nothing to restore it — and
    // scoping would not have helped, since the US is who loses the rows.
    expect(RESET_DROP_COLLECTIONS.map((e) => e.name)).not.toContain("stateRegistrationPool");
  });

  it("leaves only genuinely global reference data unscoped", () => {
    const global = RESET_DROP_COLLECTIONS.filter((e) => e.scope === "global").map((e) => e.name);
    expect(global.sort()).toEqual(["formulaGrants", "legislationTypes", "policies"]);
  });

  it("explains every entry that is not scoped by countryId", () => {
    // A `global` or `stateIds` entry is the dangerous kind — it is the shape
    // that deleted other countries' data. Each must carry its reason.
    for (const entry of RESET_DROP_COLLECTIONS) {
      if (entry.scope === "countryId") continue;
      expect(
        entry.note,
        `${entry.name} (${entry.scope}) needs a note explaining the scope`
      ).toBeTruthy();
    }
  });
});

describe("forex ordering", () => {
  // Two ordering defects in the same six lines of bootstrapGameWorld, fixed by
  // one move. Source-order assertions: driving `bootstrapGameWorld` far enough
  // to observe either would need a live database and ~40 mocked seeders, and
  // what broke is the ordering, not the values. The measured evidence is in the
  // commit message.
  const src = () =>
    fs.readFileSync(path.resolve(process.cwd(), "src/lib/admin/bootstrapGameWorld.ts"), "utf8");

  it("seeds forex BEFORE the seedOnly return", () => {
    // `resetGameWorld` deletes `exchangeRates` and `centralBanks`, and
    // `seedForex` is their only re-seeder. With it below the early return, the
    // admin "Reset Only" AND "Delete All Data" buttons — both of which post
    // without `bootstrap: true` — left a world with no exchange rates and no
    // central banks, recoverable only by pressing a different button.
    const s = src();
    expect(s.indexOf('guarded("seedForex"')).toBeGreaterThan(-1);
    expect(s.indexOf('guarded("seedForex"')).toBeLessThan(s.indexOf("if (seedOnly) {"));
  });

  it("builds the turn-1 stock snapshot AFTER forex exists", () => {
    // `generateStockExchangeSnapshots` converts each corp via `getCorpFxRate`,
    // which returns 1.0 when no rate document exists. Built before `seedForex`,
    // the snapshot mixed converted and unconverted values — and it is served
    // straight from the document by /api/stock-exchange, with both rebuild paths
    // (the turn and the 15-minute cron) skipping while paused. A freshly reset
    // world is sealed in maintenance mode, so the wrong snapshot stood for the
    // whole window an admin would be inspecting it.
    const s = src();
    expect(s.indexOf('guarded("generateStockExchangeSnapshots"')).toBeGreaterThan(
      s.indexOf('guarded("seedForex"')
    );
  });

  it("keeps the stock snapshot after initializeGameState, which it needs a turn from", () => {
    const s = src();
    expect(s.indexOf('guarded("generateStockExchangeSnapshots"')).toBeGreaterThan(
      s.indexOf("await initializeGameState()")
    );
  });
});

describe("per-country seeder roster", () => {
  // The same "which countries does this world contain" list is written out by
  // hand in several places — 104 per-country calls in bootstrapGameWorld alone —
  // and nothing forced them to agree. Two divergences were measured before the
  // reset path stopped seeding: `seedNgBudgets` ran on bootstrap but not on
  // reset, and the reset-only Eastern-Bloc budget loop covered EIGHT ids
  // including BLR and BAL, which have no `states` rows at all and are not in the
  // 1953 roster. Both are gone; these pin them shut.
  const bootstrapSrc = () =>
    ["src/lib/admin/bootstrapGameWorld.ts", "src/lib/admin/seedCountryData.ts"]
      .map((file) => fs.readFileSync(path.resolve(process.cwd(), file), "utf8"))
      .join("\n");

  const countriesWith = (re: RegExp, src: string) =>
    [...new Set([...src.matchAll(re)].map((m) => m[1].toUpperCase()))].sort();

  it("gives every country with a budget seeder a region seeder too", () => {
    // Budgets derive from regions (state.gdp), so a budget seeder without a
    // region seeder prices a country that does not exist. The converse is fine:
    // a country may have regions and no authored budget.
    const src = bootstrapSrc();
    const budgets = countriesWith(/await\s+seed([A-Z][a-z])Budgets\(/g, src);
    // A one-era world seeder (seedCA2027) writes its country's regions itself;
    // it counts only if its module really writes the states collection.
    const worldSeeders = [...src.matchAll(/await\s+seed([A-Z]{2})(\d{4})\(/g)].filter(
      ([, cc, year]) =>
        fs
          .readFileSync(
            path.resolve(process.cwd(), `src/lib/admin/seed/seed${cc}${year}.ts`),
            "utf8"
          )
          .includes("statesCollection")
    );
    const regions = [
      ...countriesWith(/await\s+seed([A-Z]{2})Regions\(/g, src),
      ...worldSeeders.map(([, cc]) => cc),
    ];
    for (const c of budgets) {
      expect(regions, `${c} has a budget seeder but no region seeder`).toContain(c);
    }
  });

  it("selects Eastern-Bloc budgets according to the regional topology", async () => {
    const { easternBlocCountryIds } = await import("./seedEasternBloc");
    const satellites = ["BG", "CS", "HU", "PL", "RO", "YU"];
    expect(easternBlocCountryIds("1953-default", true).sort()).toEqual(satellites);
    expect(easternBlocCountryIds("1979-default", true).sort()).toEqual(
      [...satellites, "UKR"].sort()
    );
    expect(easternBlocCountryIds("1953-default", false).sort()).toEqual([
      "BAL",
      "BG",
      "BLR",
      "CS",
      "HU",
      "PL",
      "RO",
      "UKR",
      "YU",
    ]);
  });

  it("keeps the reset path out of the seeding business entirely", () => {
    // `resetGameWorld` is teardown; every seeder it used to call is bootstrap's.
    // A seeder reappearing there is the double-seed coming back, and with it the
    // roster drift, since the two lists were maintained separately.
    const resetSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/admin/resetGameWorld.ts"),
      "utf8"
    );
    expect(resetSrc).not.toMatch(/await\s+seed[A-Z][a-z]Budgets\(/);
    expect(resetSrc).not.toContain("await seedAllCountryData(");
    expect(resetSrc).not.toContain("seedEasternBlocBudget");
  });
});
