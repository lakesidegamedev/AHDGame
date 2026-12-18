/**
 * Headless seeded-balance sim harness. Sets sandbox `MONGODB_URI`/`MONGODB_DB`
 * before dynamic engine imports so `getDb()` binds to the isolated sandbox
 * rather than production. Never point `SIM_MONGODB_URI` at the live DB.
 *
 * Usage:
 *   SIM_MONGODB_URI=mongodb://127.0.0.1:27018 \
 *     npx tsx scripts/sim/runWorld.ts --seed=run1 --preset=2019-default --turns=500
 *
 * Re-running the same `--seed`/`--db` skips bootstrap and continues from the
 * current turn. Add `--profile-queries` for per-phase Mongo command counts.
 */

// Type-only import — erased at compile time, does not trigger module evaluation,
// so it cannot race the env-var setup below (which must run before any *runtime*
// import that touches @/lib/mongodb).
import type {
  GameState,
  NppForeignPolicyMode,
  NppForeignPolicyStage,
} from "@/lib/db/types/gameState";
import { worldsimQueryMonitoringRequested } from "./queryMonitoring";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameHealthSummary } from "@/lib/db/types/gameHealthSnapshot";
import type { TurnLog } from "@/lib/db/types/turnLog";
import type { WorldsimCorporationBootstrapResult } from "@/lib/sim/worldsimCorporationBootstrap";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { applyCloneControllerPolicy } from "@/lib/sim/cloneControllers";
import {
  evaluateActorCoverage,
  actorCoverageWarnings,
  uncoveredEntries,
  type ActorCoverageManifest,
  type SimActorMode,
} from "@/lib/sim/actorCoverage";
import { parseSimActorMode } from "@/lib/sim/syntheticActors";
import { completedTurnProgress } from "./simStatusMirror";
import { preservedAutonomyLevel } from "./preparedSandbox";
import {
  allFeatureFlagsGameStateSet,
  economicExperimentConfigSet,
  isGameplayOverrideArg,
  parseEquityLiquidityFacilityEnabled,
  parseFrontierEntryExperimentArg,
  parseOptionalBoolean,
  SIM_ALL_FEATURE_FLAGS_EXCLUDE,
} from "@/lib/sim/economicExperiment";

interface SimRunDoc {
  _id: string;
  runId: string;
  preset: string;
  seed: string;
  dbName: string;
  status: "running" | "completed" | "failed";
  currentTurn?: number;
  startedAt: Date;
  completedAt?: Date;
  updatedAt: Date;
  error: string | null;
  lastMessage?: string;
  lastWarnings?: string[];
  health?: GameHealthSummary | null;
  openingLedgerSnapshot?: import("./openingLedgerSnapshot").OpeningLedgerSnapshot;
  /** Pinned-source identity: requested pin plus the commit that executed this run. */
  source?: {
    worktree?: string | null;
    requestedCommit?: string | null;
    executedPath: string;
    executedCommit?: string | null;
  };
  // Elections-only run metadata (sim-only).
  simTurnPhaseMode?: "full" | "elections-only" | "economy-only" | "macro-only";
  electionScope?: string[] | null;
  emptyCandidateSupplyCountries?: string[];
  economicExperiment?: {
    canonicalFreightBillingEnabled?: boolean;
    shortageResponsiveSourcingEnabled?: boolean;
    indexFundBondLiquidityEnabled?: boolean;
    sovereignIssuanceConsolidationEnabled?: boolean;
    domesticSovereignBondCoverageEnabled?: boolean;
    equityLiquidityFacilityEnabled?: boolean;
    nppMarketCoverageEnabled?: boolean;
    nppFragileMarketSupplyEnabled?: boolean;
  };
  frontierEntryExperimentEnabled?: boolean;
  nppForeignPolicyMode?: NppForeignPolicyMode;
  nppForeignPolicyStage?: NppForeignPolicyStage;
  /** Simulation actor mode: pure NPP autonomy vs synthetic actors. */
  actorMode?: SimActorMode;
  /** Durable seven-family 1991-to-2027 telemetry interval for qualification runs. */
  crisisHorizonTelemetry?: {
    schemaVersion: number;
    expectedFirstTurn: number;
    expectedLastTurn: number;
    families: number;
  };
  /** End-of-turn observed CPI/rate/scrutiny, separate from operational arrays. */
  centralBankCredibilityTelemetry?: {
    schemaVersion: 1;
    expectedFirstTurn: number;
    expectedLastTurn: number;
    bankIds: string[];
  };
  /** Effective-run actor-coverage manifest evaluated from live sandbox counts. */
  actorCoverage?: ActorCoverageManifest;
  preservePlayerRail?: boolean;
  preserveLiveConfig?: boolean;
  /** Autonomy tier and local-world difficulty the run was configured with. */
  autonomyLevel?: string;
  difficulty?: string;
  /** Fresh-bootstrap seed conformance summary. */
  bootstrapConformance?: {
    status: "reported" | "skipped-existing" | "diagnostic-error";
    summary: string;
    baselineCaptured: boolean;
    reportId?: unknown;
    ranAt?: Date | null;
    ok?: number | null;
    warn?: number | null;
    critical?: number | null;
  };
  /** Sim-only synthetic producer augmentation, not historical opening-economy fidelity. */
  corporationBootstrap?: WorldsimCorporationBootstrapResult & {
    mode: "sim-augmentation";
    perSectorCount: number;
  };
}

function arg(flag: string): string | undefined {
  const prefix = `--${flag}=`;
  const found = process.argv.find((v) => v.startsWith(prefix));
  return found?.slice(prefix.length);
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(`--${flag}`);
}

function scalarConfig(
  doc: Record<string, unknown> | null
): Record<string, boolean | number | string | null> {
  const out: Record<string, boolean | number | string | null> = {};
  for (const [key, value] of Object.entries(doc ?? {})) {
    if (
      key !== "_id" &&
      (value === null || ["boolean", "number", "string"].includes(typeof value))
    ) {
      out[key] = value as boolean | number | string | null;
    }
  }
  return out;
}

/**
 * Autonomy tier forced for the run (defaults to v6; name levels explicitly in
 * A/B runs so default updates do not shift baselines).
 */
const AUTONOMY_LEVEL = (arg("autonomy") ?? "v6") as "v3" | "v4" | "v5" | "v6" | "v7";
if (!(["v3", "v4", "v5", "v6", "v7"] as const).includes(AUTONOMY_LEVEL)) {
  throw new Error(`--autonomy must be v3, v4, v5, v6, or v7 (got "${AUTONOMY_LEVEL}")`);
}

/**
 * Local-world difficulty for the run. Writes a `singleplayerConfig` onto the
 * sandbox `gameState`, which is what both halves of difficulty key off:
 * `singleplayerDifficulty/rules/index.ts` for NPP resources and
 * `singleplayerDifficulty/rules/behavior.ts` for decision competence.
 *
 * Omitted leaves `singleplayerConfig` absent, which is exactly a hosted world —
 * resolving to `normal` everywhere. So a run without this flag is unchanged from
 * every run of this harness that came before it.
 */
const SIM_DIFFICULTIES = ["easy", "normal", "hard"] as const;
const difficultyRaw = arg("difficulty");
if (
  difficultyRaw &&
  !SIM_DIFFICULTIES.includes(difficultyRaw as (typeof SIM_DIFFICULTIES)[number])
) {
  throw new Error(`--difficulty must be one of ${SIM_DIFFICULTIES.join(", ")}`);
}
const difficulty = difficultyRaw as (typeof SIM_DIFFICULTIES)[number] | undefined;
const foreignPolicyMode = (arg("foreign-policy") ?? "shadow") as NppForeignPolicyMode;
if (!(["off", "shadow", "active"] as const).includes(foreignPolicyMode)) {
  throw new Error(`--foreign-policy must be off, shadow, or active (got "${foreignPolicyMode}")`);
}
const foreignPolicyStage = (arg("foreign-policy-stage") ?? "war") as NppForeignPolicyStage;
if (!(<const>["votes", "proposals", "trade", "support", "war"]).includes(foreignPolicyStage)) {
  throw new Error(
    `--foreign-policy-stage must be votes, proposals, trade, support, or war (got "${foreignPolicyStage}")`
  );
}

const SIM_MONGODB_URI = process.env.SIM_MONGODB_URI;
if (!SIM_MONGODB_URI) {
  console.error(
    "SIM_MONGODB_URI is required — point this at an ISOLATED sandbox MongoDB " +
      "(e.g. mongodb://127.0.0.1:27018), never production."
  );
  process.exit(1);
}

const seed = arg("seed") ?? "default";
const preset = arg("preset") ?? DEFAULT_SEED_PRESET;
const turns = Number(arg("turns") ?? "500");

const canonicalFreightBillingEnabled = parseOptionalBoolean(
  arg("canonical-freight-billing"),
  "canonical-freight-billing"
);
const shortageResponsiveSourcingEnabled = parseOptionalBoolean(
  arg("shortage-responsive-sourcing"),
  "shortage-responsive-sourcing"
);
const indexFundBondLiquidityEnabled = parseOptionalBoolean(
  arg("index-fund-bond-liquidity"),
  "index-fund-bond-liquidity"
);
const nppFundRedemptionEnabled = parseOptionalBoolean(
  arg("npp-fund-redemption"),
  "npp-fund-redemption"
);
// Experiment flag: sovereign tranche consolidation (absent keeps scheduler default).
const sovereignIssuanceConsolidationEnabled = parseOptionalBoolean(
  arg("sovereign-issuance-consolidation"),
  "sovereign-issuance-consolidation"
);
// Experiment flag: domestic sovereign bond coverage (absent keeps scheduler default).
const domesticSovereignBondCoverageEnabled = parseOptionalBoolean(
  arg("domestic-sovereign-bond-coverage"),
  "domestic-sovereign-bond-coverage"
);
// Canonical flag is --equity-liquidity-facility; the deprecated
// --equity-liquidity alias still parses so older scripts keep working.
const equityLiquidityFacilityEnabled = parseEquityLiquidityFacilityEnabled(arg);
const nppMarketCoverageEnabled = parseOptionalBoolean(
  arg("npp-market-coverage"),
  "npp-market-coverage"
);
const nppFragileMarketSupplyEnabled = parseOptionalBoolean(
  arg("npp-fragile-market-supply"),
  "npp-fragile-market-supply"
);
// Frontier-entry experiment gate on gameState (absent leaves sandbox default untouched).
const frontierEntryExperimentEnabled = parseFrontierEntryExperimentArg(
  arg("frontier-entry-experiment")
);
// Clone mode: sandbox pre-loaded from live snapshot; skip bootstrap and autonomize player corps.
const cloneMode = hasFlag("clone-mode");
const preserveLiveConfig = hasFlag("preserve-live-config");
if (preserveLiveConfig && !cloneMode)
  throw new Error("--preserve-live-config requires --clone-mode");
const investmentSnapshots = arg("sector-investment-snapshots");
// Scarcity drift A/B (week-1 clearing balance pass): seeds
// commodityScarcityDriftEnabled on the sandbox gameConfig so the run
// exercises the persistent-imbalance price integrator.
const scarcityDrift = hasFlag("scarcity-drift");
// Brand loyalty A/B (Package A): --brand-loyalty seeds brandLoyaltyEnabled;
// --brand-loyalty-slice additionally enables the loyal-slice pre-pass.
const brandLoyalty = hasFlag("brand-loyalty");
const brandLoyaltySlice = hasFlag("brand-loyalty-slice");
const sectorQuality = hasFlag("quality");
const demographicsDemand = hasFlag("demographics");
const allFeatureFlags = hasFlag("all-feature-flags");
const campaignEraPriceLevelEnabled = parseOptionalBoolean(
  arg("campaign-era-price-level"),
  "campaign-era-price-level"
);
// Command Economy v2 A/B: --command-economy enables commandEconomyEnabled on the
// sandbox gameConfig. Unlike the other tier flags this MUST be set BEFORE
// bootstrap (below), because the multi-SOE split in the budget seed reads the
// flag at seed time — flip it after bootstrap and RU/CN seed as single NatCorps.
const commandEconomy = hasFlag("command-economy");
// Supply-side growth A/B: enables the existing gameState gate after bootstrap.
// Kept explicit so baseline runs remain byte-identical unless requested.
const macroGrowth = hasFlag("macro-growth");
// Founding phase override. Leave unset to get the preset's own default
// (`presetDefaultsToFoundingPhase`, currently 1953-default only), mirroring
// `resetAndBootstrapGameWorld`'s semantics exactly. Pass `--pre-iteration` /
// `--no-pre-iteration` to force it on/off (e.g. to found 1979-default, which
// has founding-shaped seed data but stays opt-in on the admin path too; see
// presetSelector.ts). Without this, the sim never ran the founding phase at
// all: bootstrapGameWorld() was called directly, never threading the
// `preIteration` option resetAndBootstrapGameWorld supplies, so the founding
// election's every-seat-at-once cycle-0 race never spawned.
const preIterationOverride = hasFlag("pre-iteration")
  ? true
  : hasFlag("no-pre-iteration")
    ? false
    : undefined;

// SIM-ONLY turn-phase profile. The elections-only and economy-only modes isolate
// one side of the simulation for faster balance runs. Applied to the sandbox
// gameConfig below. Default: full turn.
const SIM_TURN_PHASE_MODES = ["full", "elections-only", "economy-only", "macro-only"];
const modeRaw = arg("mode");
if (modeRaw && !SIM_TURN_PHASE_MODES.includes(modeRaw)) {
  console.error(`--mode must be one of ${SIM_TURN_PHASE_MODES.join(", ")}`);
  process.exit(1);
}
const simTurnPhaseMode = modeRaw as
  "full" | "elections-only" | "economy-only" | "macro-only" | undefined;
// Omitted means pure NPP autonomy; explicit values fail fast before sandbox setup.
const actorMode = parseSimActorMode(arg("actors"));
const electionsOnly = simTurnPhaseMode === "elections-only";
const economyOnly = simTurnPhaseMode === "economy-only";
const macroOnly = simTurnPhaseMode === "macro-only";

// Election country scope: comma-separated allowlist (e.g. --countries=US,UK,DE).
// Omitted → global (the preset's default election roster). Narrows seeding and,
// via countryGameStates.status, which countries actually spawn/run elections.
// IDs are validated against ALL_COUNTRY_IDS inside main() (after the dynamic
// import), keeping this top-level block free of runtime @/lib imports.
const countriesRaw = arg("countries");
const electionScope: Set<string> | null = countriesRaw
  ? new Set(
      countriesRaw
        .split(",")
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean)
    )
  : null;

// Non-Cold-War presets restrict backfill/corp-spawning to fully seeded countries;
// Cold-War presets (1953/1979) enable all country seeds without this filter.
const SIM_HARNESS_COUNTRIES = new Set(["US", "UK", "DE", "JP", "CN", "BR", "NG", "IE"]);
const isColdWarPreset = preset === "1953-default" || preset === "1979-default";
const inSimScope = (countryId: string) =>
  (isColdWarPreset || SIM_HARNESS_COUNTRIES.has(countryId)) &&
  (!electionScope || electionScope.has(countryId));
/** Pinned source requested by the worker; child re-checks HEAD and fails closed on mismatch. */
const sourceWorktree = arg("source-worktree");
const sourceCommit = arg("source-commit");
if ((sourceWorktree === undefined) !== (sourceCommit === undefined)) {
  throw new Error("--source-worktree and --source-commit must both be set (got only one)");
}
if (sourceCommit !== undefined && !/^[0-9a-f]{40}$/.test(sourceCommit)) {
  throw new Error(
    `--source-commit must be a full 40-hex commit SHA (got ${JSON.stringify(sourceCommit)})`
  );
}

const dbName = arg("db") ?? `ahd_sim_${seed}`.replace(/[^a-zA-Z0-9_-]/g, "_");
const checkpointEvery = Number(arg("checkpoint-every") ?? "10");
const runId = arg("run-id") ?? `${seed}-${dbName}`;
const quiet = hasFlag("quiet");
// In clone mode this preserves the restored world's player corporation CEOs.
// Without it, clone mode converts all human-run corporations to NPP so the
// sandbox can run unattended.
const preservePlayerRail = preserveLiveConfig || hasFlag("preserve-player-rail");

if (preserveLiveConfig && process.argv.some(isGameplayOverrideArg)) {
  throw new Error("--preserve-live-config cannot be combined with gameplay overrides");
}

if (quiet) {
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
  console.warn = () => {};
}

if (!Number.isFinite(turns) || turns <= 0) {
  console.error(`--turns must be a positive number, got ${arg("turns")}`);
  process.exit(1);
}

// Must happen before any @/lib import that might transitively touch mongodb.ts.
// NODE_ENV is typed read-only by @types/node; this is the standard escape hatch.
(process.env as { NODE_ENV: string }).NODE_ENV = "test";
// Query diagnostics force extra BSON decoding in the driver. Keep them opt-in;
// phase wall timings remain available during ordinary runs.
process.env.AHD_TURN_ROUNDTRIP_MONITOR = worldsimQueryMonitoringRequested(process.argv, process.env)
  ? "1"
  : "0";
process.env.MONGODB_URI = SIM_MONGODB_URI;
process.env.MONGODB_DB = dbName;
process.env.SIM_RNG_SALT = seed;

function seededRandom(seedText: string): () => number {
  let state = 2_166_136_261;
  for (let index = 0; index < seedText.length; index++) {
    state ^= seedText.charCodeAt(index);
    state = Math.imul(state, 16_777_619);
  }
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// All remaining engine Math.random callers share the run seed. Individual
// configurations are repeatable even when active policy consumes a different
// number of random draws than the off control.
Math.random = seededRandom(seed);

function log(msg: string) {
  if (!quiet) {
    console.log(`[sim:${runId}] ${msg}`);
  }
}

async function main() {
  const { getDb } = await import("@/lib/mongodb");
  const { bootstrapGameWorld } = await import("@/lib/admin/bootstrapGameWorld");
  const { assertSeedContractForReset } = await import("@/lib/admin/resetPreflight");
  const { forceFullAutonomy, stampInitialGameClock } = await import("@/lib/sim/forceFullAutonomy");
  const { backfillMissingSeats } = await import("@/lib/sim/backfillMissingSeats");
  const { bootstrapWorldsimCorporations } = await import("@/lib/sim/worldsimCorporationBootstrap");
  const { processTurn, initializeGameState } = await import("@/lib/turnSystem");
  const { presetDefaultsToFoundingPhase } = await import("@/lib/seeds/presetSelector");
  const { ALL_COUNTRY_IDS } = await import("@/lib/constants/countries");
  const { snapshotParliamentSeats } = await import("@/lib/turn/parliamentSeatsSnapshot");
  const { snapshotCorporationsByCountry } = await import("@/lib/turn/corporationCountrySnapshot");

  const db = await getDb();
  const preservedState = preserveLiveConfig
    ? await db.collection("gameState").findOne({ _id: "current" as never })
    : null;
  const requestedAutonomyLevel = AUTONOMY_LEVEL;
  const effectiveAutonomyLevel = preserveLiveConfig
    ? preservedAutonomyLevel(preservedState?.nppAutonomyLevel)
    : requestedAutonomyLevel;

  // Executed source identity; fail closed if a pinned SHA disagrees with HEAD.
  const { execFileSync } = await import("child_process");
  const executedPath = process.cwd();
  let executedCommit: string | null = null;
  try {
    executedCommit = (
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: executedPath,
        encoding: "utf8",
      }) as string
    ).trim();
  } catch {
    executedCommit = null;
  }
  if (sourceCommit !== undefined && executedCommit !== null && executedCommit !== sourceCommit) {
    throw new Error(
      `Pinned source mismatch: requested ${sourceCommit} but executing ${executedCommit} in ${executedPath}`
    );
  }
  const source: NonNullable<SimRunDoc["source"]> = {
    worktree: sourceWorktree ?? null,
    requestedCommit: sourceCommit ?? null,
    executedPath,
    executedCommit,
  };

  // Guardrail: refuse to run against a DB that looks like a real world — a
  // misconfigured SIM_MONGODB_URI/--db combo would otherwise get bulldozed by
  // bootstrap's seeders, or worse, have its NPPs hijacked by forceFullAutonomy.
  const userCount = await db
    .collection("users")
    .countDocuments()
    .catch(() => 0);
  if (userCount > 0 && !cloneMode) {
    throw new Error(
      `Refusing to run: target DB "${dbName}" already has ${userCount} user(s) registered — ` +
        "this looks like a real world, not a sandbox. Use a fresh --db name, or pass --clone-mode " +
        "if this DB is a deliberate restore of the live world to be run AI-driven."
    );
  }

  log(
    `RNG_DETERMINISM: SIM_RNG_SALT="${seed}" seeds the NPP decision streams, and the ` +
      "harness replaces Math.random before dynamic engine imports. The same seed and options " +
      "therefore reproduce gameplay draws across fresh worlds; generated IDs and timestamps " +
      "remain intentionally different."
  );

  const simRuns = db.collection<SimRunDoc>("simRuns");
  const existing = await simRuns.findOne({ _id: runId });

  const officialsCount = await db.collection("electedOfficials").countDocuments();
  const nppsCount = await db.collection("npps").countDocuments({ retiredAt: null });
  const alreadyBootstrapped = officialsCount > 0 || nppsCount > 0;

  // Single source of truth for the rest of this run - see the CLI-flag
  // comment above for why LEAVE-UNSET falls back to the preset default.
  const preIteration = preIterationOverride ?? presetDefaultsToFoundingPhase(preset);

  if (!alreadyBootstrapped) {
    assertSeedContractForReset(preset);
    // Order matters: bootstrapGameWorld's OWN internal initializeGameState()
    // call is idempotent (returns the existing doc untouched if one already
    // exists) — so the gameState clock must be created and stamped to the
    // right preset BEFORE bootstrapGameWorld runs, not after. Found the hard
    // way: stamping after bootstrap left region/demographic data correctly
    // 1991-flavored but every election bootstrapGameWorld spawns internally
    // (ensurePerpetualElections/ensureUKElections/etc., all called using
    // whatever gameState already existed at call time) anchored to the
    // 2019-ish default instead — 364 of 424 elections came back with years in
    // the 2020s. Pre-stamping here means those calls see the right preset
    // from the start.
    log(
      `Initializing game clock for ${preset} before bootstrap (so internally-seeded elections anchor correctly)`
    );
    await initializeGameState();
    await stampInitialGameClock(db, preset);

    // Stamp gameState.preIteration directly before bootstrapGameWorld's ensure*Elections calls:
    // the bootstrap option only controls seeding and does not write this gameState flag.
    if (preIteration) {
      await db
        .collection<GameState>("gameState")
        .updateOne(
          { _id: "current" },
          { $set: { preIteration: { active: true, startedTurn: 1 }, preIterationTurns: 0 } }
        );
      log(
        `Pre-iteration founding phase ON for ${preset}${
          preIterationOverride === undefined ? " (preset default)" : " (explicit)"
        }: chambers seed vacant, a cycle-0 founding election seats every seat ` +
          "simultaneously, and the calendar/cycle/end-date stay pinned to the era start until it resolves"
      );
    }

    // Command Economy v2: the flag must be live BEFORE bootstrap so the budget
    // seed splits RU/CN into per-sector SOEs (and the whole run exercises the
    // planned-economy phases). Set here, not in the post-bootstrap tier block.
    if (commandEconomy) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne({ _id: "default" }, { $set: { commandEconomyEnabled: true } }, { upsert: true });
      log("Set commandEconomyEnabled=true on sandbox gameConfig (before bootstrap)");
    }

    log(
      `Bootstrapping world (preset=${preset}, db=${dbName}${preIteration ? ", pre-iteration" : ""})`
    );
    await bootstrapGameWorld({ db, mode: "historical", preset, log, preIteration });

    // Persist fresh-bootstrap seed conformance before sim-only state mutations below.
    const { runWorldsimBootstrapConformance, buildWorldsimFeatureManifest } =
      await import("@/lib/sim/worldsimBootstrapConformance");
    const bootstrapConformance = await runWorldsimBootstrapConformance(db, {
      runId,
      seed,
      preset,
      sourceRevision: executedCommit,
      sourceWorktree: sourceWorktree ?? null,
      featureManifest: buildWorldsimFeatureManifest({
        autonomyLevel: effectiveAutonomyLevel,
        actorMode,
        simTurnPhaseMode: simTurnPhaseMode ?? "full",
        preIteration,
        preservePlayerRail,
        commandEconomy,
        scarcityDrift,
        brandLoyalty,
        brandLoyaltySlice,
        sectorQuality,
        demographicsDemand,
        macroGrowth,
        allFeatureFlags,
        canonicalFreightBillingEnabled,
        shortageResponsiveSourcingEnabled,
        indexFundBondLiquidityEnabled,
        sovereignIssuanceConsolidationEnabled,
        domesticSovereignBondCoverageEnabled,
        equityLiquidityFacilityEnabled,
        nppMarketCoverageEnabled,
        nppFragileMarketSupplyEnabled,
        frontierEntryExperimentEnabled,
        difficulty,
      }),
    });
    log(`Bootstrap seed conformance: ${bootstrapConformance.summary}`);
    if (
      bootstrapConformance.status === "diagnostic-error" ||
      (bootstrapConformance.report?.summary.critical ?? 0) > 0
    ) {
      throw new Error(
        `Refusing to advance a world with critical bootstrap findings: ${bootstrapConformance.summary}`
      );
    }

    if (scarcityDrift) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne(
          { _id: "default" },
          { $set: { commodityScarcityDriftEnabled: true } },
          { upsert: true }
        );
      log(`Set commodityScarcityDriftEnabled=true on sandbox gameConfig`);
    }
    if (brandLoyalty || brandLoyaltySlice) {
      await db.collection<GameConfig>("gameConfig").updateOne(
        { _id: "default" },
        {
          $set: {
            brandLoyaltyEnabled: true,
            ...(brandLoyaltySlice ? { brandLoyaltySliceEnabled: true } : {}),
          },
        },
        { upsert: true }
      );
      log(
        `Set brandLoyaltyEnabled=true${brandLoyaltySlice ? " + brandLoyaltySliceEnabled=true" : " (shadow)"} on sandbox gameConfig`
      );
    }
    if (sectorQuality) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne({ _id: "default" }, { $set: { sectorQualityEnabled: true } }, { upsert: true });
      log(`set sectorQualityEnabled=true`);
    }
    if (demographicsDemand) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne(
          { _id: "default" },
          { $set: { demographicsDemandEnabled: true } },
          { upsert: true }
        );
      log(`set demographicsDemandEnabled=true`);
    }

    log(
      `Forcing NPP autonomy (${effectiveAutonomyLevel}, foreign policy ${foreignPolicyMode}/${foreignPolicyStage}, player rail ${preservePlayerRail ? "preserved" : "disabled"})`
    );
    await forceFullAutonomy(
      db,
      effectiveAutonomyLevel,
      foreignPolicyMode,
      foreignPolicyStage,
      preservePlayerRail
    );

    if (difficulty) {
      log(`Setting local-world difficulty (${difficulty})`);
      await db.collection<GameState>("gameState").updateOne(
        { _id: "current" },
        {
          $set: {
            singleplayerConfig: {
              mode: "worldsim",
              difficulty,
              nppAutonomyLevel: effectiveAutonomyLevel,
              featureFlags: {},
              permanentHeadOfState: false,
              configuredAt: new Date(),
            },
          },
        }
      );
    }

    // Backfill chambers short of their configured seat count with synthetic NPPs.
    // Skipped under --pre-iteration so founding cycle-0 races start with vacant chambers.
    if (preIteration) {
      log("Skipping seat backfill — --pre-iteration requires chambers to start VACANT");
    } else {
      log("Backfilling any legislative chambers short of their configured seat count");
    }
    let seatsBackfilled = 0;
    for (const countryId of preIteration ? [] : ALL_COUNTRY_IDS) {
      if (!inSimScope(countryId)) continue;
      const { house, senate, subNational } = await backfillMissingSeats(db, countryId);
      if (house || senate || subNational) {
        log(
          `  ${countryId}: +${house} lower-chamber, +${senate} upper-chamber, +${subNational} sub-national NPP seats`
        );
        seatsBackfilled += house + senate + subNational;
      }
    }
    log(`Backfill complete: ${seatsBackfilled} seats filled across all countries`);

    // Augment missing producer corporations (3 per sector) for intra-sector sim
    // competition without altering live bootstrap; skipped when economy is frozen.
    let corporationBootstrap: SimRunDoc["corporationBootstrap"];
    if (electionsOnly) {
      log("elections-only: skipping NPP corporation spawn (economy is frozen this run)");
    } else {
      log("Augmenting NPP producers to three per sector from conserved unowned capacity");
      // Eligibility (planned economies keep their SOEs, zero private attempts)
      // is determined inside, against the marketization-dial gate, before any
      // creation attempt.
      const corpBootstrap = await bootstrapWorldsimCorporations(db, {
        countryIds: ALL_COUNTRY_IDS.filter(inSimScope),
        perSectorCount: 3,
        log,
      });
      corporationBootstrap = {
        mode: "sim-augmentation",
        perSectorCount: 3,
        ...corpBootstrap,
      };
      log(
        `Corporation augmentation complete: ${corpBootstrap.countriesSeeded} countries augmented`
      );
    }

    await simRuns.updateOne(
      { _id: runId },
      {
        $setOnInsert: { runId, preset, seed, dbName, startedAt: new Date() },
        $set: {
          status: "running",
          currentTurn: 0,
          error: null,
          source,
          ...(corporationBootstrap ? { corporationBootstrap } : {}),
          autonomyLevel: effectiveAutonomyLevel,
          ...(difficulty ? { difficulty } : {}),
          bootstrapConformance: {
            status: bootstrapConformance.status,
            summary: bootstrapConformance.summary,
            baselineCaptured: bootstrapConformance.baselineCaptured,
            reportId: bootstrapConformance.report?._id ?? null,
            ranAt: bootstrapConformance.report?.ranAt ?? null,
            ok: bootstrapConformance.report?.summary.ok ?? null,
            warn: bootstrapConformance.report?.summary.warn ?? null,
            critical: bootstrapConformance.report?.summary.critical ?? null,
          },
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );
  } else {
    log(
      `World already bootstrapped (${officialsCount} officials, ${nppsCount} NPPs) — ` +
        `${existing ? "resuming" : "adopting un-tracked"} run, skipping bootstrap`
    );
    await simRuns.updateOne(
      { _id: runId },
      {
        $setOnInsert: { runId, preset, seed, dbName, startedAt: new Date() },
        $set: {
          status: "running",
          error: null,
          source,
          autonomyLevel: effectiveAutonomyLevel,
          ...(difficulty ? { difficulty } : {}),
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );
  }

  // Shadow ledger runs in the headless sim (OFF in prod) to exercise the per-turn reconciler.
  const economicExperiment = {
    canonicalFreightBillingEnabled,
    shortageResponsiveSourcingEnabled,
    indexFundBondLiquidityEnabled,
    nppFundRedemptionEnabled,
    sovereignIssuanceConsolidationEnabled,
    domesticSovereignBondCoverageEnabled,
    equityLiquidityFacilityEnabled,
    nppMarketCoverageEnabled,
    nppFragileMarketSupplyEnabled,
  };
  const economicExperimentSet = economicExperimentConfigSet(economicExperiment);
  if (Object.keys(economicExperimentSet).length > 0) {
    await db
      .collection<GameConfig>("gameConfig")
      .updateOne({ _id: "default" }, { $set: economicExperimentSet }, { upsert: true });
    await simRuns.updateOne(
      { _id: runId },
      { $set: { economicExperiment: economicExperimentSet, updatedAt: new Date() } }
    );
    log(`Economic experiment overrides: ${JSON.stringify(economicExperimentSet)}`);
  }

  if (campaignEraPriceLevelEnabled !== undefined) {
    await db
      .collection<GameConfig>("gameConfig")
      .updateOne({ _id: "default" }, { $set: { campaignEraPriceLevelEnabled } }, { upsert: true });
    await simRuns.updateOne(
      { _id: runId },
      { $set: { campaignEraPriceLevelEnabled, updatedAt: new Date() } }
    );
    log(`Campaign era price-level override: ${String(campaignEraPriceLevelEnabled)}`);
  }

  // Frontier-entry experiment gate lives on gameState (apply for fresh, resumed, and clone worlds).
  if (frontierEntryExperimentEnabled !== undefined) {
    await db
      .collection<GameState>("gameState")
      .updateOne({ _id: "current" }, { $set: { frontierEntryExperimentEnabled } });
    await simRuns.updateOne(
      { _id: runId },
      { $set: { frontierEntryExperimentEnabled, updatedAt: new Date() } }
    );
    log(
      `Frontier-entry experiment gate: frontierEntryExperimentEnabled=${String(frontierEntryExperimentEnabled)} on sandbox gameState`
    );
  }

  await db
    .collection<{ _id: string; ledgerShadow?: boolean }>("gameConfig")
    .updateOne({ _id: "default" }, { $set: { ledgerShadow: true } }, { upsert: true });
  log("Shadow ledger enabled for this run (ledgerShadow=true)");

  if (cloneMode && !preserveLiveConfig) {
    // The DB is a restore of the live world. By default make it AI-driven:
    // flip every human-run corp to an NPP-run one, and
    // open the world-level autonomy gates (forceFullAutonomy). With
    // --preserve-player-rail, retain existing corporation controllers while
    // still applying the world-level gates. Order: any corp
    // conversion before autonomy gates, so the first turn sees the requested
    // controller and economy posture.
    if (scarcityDrift) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne(
          { _id: "default" },
          { $set: { commodityScarcityDriftEnabled: true } },
          { upsert: true }
        );
      log(`[clone] set commodityScarcityDriftEnabled=true on cloned gameConfig`);
    }
    if (brandLoyalty || brandLoyaltySlice) {
      await db.collection<GameConfig>("gameConfig").updateOne(
        { _id: "default" },
        {
          $set: {
            brandLoyaltyEnabled: true,
            ...(brandLoyaltySlice ? { brandLoyaltySliceEnabled: true } : {}),
          },
        },
        { upsert: true }
      );
      log(
        `[clone] set brandLoyaltyEnabled=true${brandLoyaltySlice ? " + brandLoyaltySliceEnabled=true" : " (shadow)"} on cloned gameConfig`
      );
    }
    if (sectorQuality) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne({ _id: "default" }, { $set: { sectorQualityEnabled: true } }, { upsert: true });
      log(`set sectorQualityEnabled=true`);
    }
    if (demographicsDemand) {
      await db
        .collection<GameConfig>("gameConfig")
        .updateOne(
          { _id: "default" },
          { $set: { demographicsDemandEnabled: true } },
          { upsert: true }
        );
      log(`set demographicsDemandEnabled=true`);
    }
    const converted = await applyCloneControllerPolicy(db, log, preservePlayerRail);
    if (converted > 0) log(`[clone] autonomized ${converted} human-run corporations → ceoType=npp`);
    log(`[clone] forcing full NPP autonomy (world/country gates → ${effectiveAutonomyLevel})`);
    await forceFullAutonomy(
      db,
      effectiveAutonomyLevel,
      foreignPolicyMode,
      foreignPolicyStage,
      preservePlayerRail
    );
  }

  // ── SIM-ONLY: mark this database as a sandbox world ───────────────────────
  // Unconditional and idempotent, and it must stay that way: the guard this
  // disables (turnSystem.ts's cron-drift auto-pause) fires precisely on RESUMED
  // worlds, whose last completed turn is hours or days old. Stamping this only
  // at bootstrap would leave every pre-existing sandbox db unmarked — i.e. it
  // would fix nothing for exactly the worlds that need it.
  await db
    .collection<GameConfig>("gameConfig")
    .updateOne({ _id: "default" }, { $set: { simSandbox: true } }, { upsert: true });

  if (allFeatureFlags) {
    const { DEFAULT_GAME_STATE_FLAGS } = await import("@/lib/seeds/reference/featureFlagDefaults");
    // Experimental gates stay out: arming the frontier-entry trial as a side
    // effect of a full-feature sweep would bypass its evidence gate.
    const enabledFlags = allFeatureFlagsGameStateSet(
      DEFAULT_GAME_STATE_FLAGS as unknown as Record<string, unknown>
    );
    await db
      .collection<GameState>("gameState")
      .updateOne({ _id: "current" }, { $set: enabledFlags });
    log(
      `Enabled all ${Object.keys(enabledFlags).length} compatible gameplay boolean flags (excluded experimental gates: ${[...SIM_ALL_FEATURE_FLAGS_EXCLUDE].join(", ")})`
    );
  }

  // ── SIM-ONLY: elections-only turn profile + country scope ──────────────────
  // Runs for fresh, resumed AND clone worlds (idempotent) so the profile always
  // takes effect before the turn loop.
  if (simTurnPhaseMode) {
    await db
      .collection<GameConfig>("gameConfig")
      .updateOne({ _id: "default" }, { $set: { simTurnPhaseMode } }, { upsert: true });
    log(
      `Set simTurnPhaseMode="${simTurnPhaseMode}" on sandbox gameConfig` +
        (electionsOnly
          ? ": economy, finance, and ledger phases skipped each turn"
          : economyOnly
            ? ": political and random-event phases skipped each turn"
            : macroOnly
              ? ": corporate, political, and heavy-ledger phases skipped each turn"
              : "")
    );
  }
  if (electionScope) {
    const known = new Set<string>(ALL_COUNTRY_IDS as readonly string[]);
    const unknown = [...electionScope].filter((c) => !known.has(c));
    if (unknown.length) {
      throw new Error(
        `--countries has unknown id(s): ${unknown.join(", ")}. Known: ${[...known].join(",")}`
      );
    }
    // Turn election spawning ON for scoped countries (status "active" — lights up
    // NG/CN/etc. that gate spawning on countryGameStates.status via
    // countryElectionsLive) and OFF for other seedable countries. US is the
    // ungated base country and always runs; the report filters to scope anyway.
    for (const countryId of electionScope) {
      await db
        .collection<{ _id: string; status: string }>("countryGameStates")
        .updateOne({ _id: countryId }, { $set: { status: "active" } }, { upsert: true });
    }
    const disabled = (ALL_COUNTRY_IDS as readonly string[]).filter(
      (c) =>
        c !== "US" && !electionScope.has(c) && (isColdWarPreset || SIM_HARNESS_COUNTRIES.has(c))
    );
    for (const countryId of disabled) {
      await db
        .collection<{ _id: string; status: string }>("countryGameStates")
        .updateOne({ _id: countryId }, { $set: { status: "coming-soon" } }, { upsert: true });
    }
    log(
      `Election scope: [${[...electionScope].join(",")}] active; ` +
        `${disabled.length} other seedable countries set coming-soon (US always runs)`
    );
  }
  await simRuns.updateOne(
    { _id: runId },
    {
      $set: {
        simTurnPhaseMode: simTurnPhaseMode ?? "full",
        electionScope: electionScope ? [...electionScope] : null,
        nppForeignPolicyMode: preserveLiveConfig
          ? (preservedState?.nppForeignPolicyMode ?? null)
          : foreignPolicyMode,
        nppForeignPolicyStage: preserveLiveConfig
          ? (preservedState?.nppForeignPolicyStage ?? null)
          : foreignPolicyStage,
        actorMode,
        preservePlayerRail,
        preserveLiveConfig,
        effectiveConfigInitial: {
          capturedAtTurn: Number(
            (await db.collection<GameState>("gameState").findOne({ _id: "current" }))
              ?.currentTurn ?? 0
          ),
          gameState: scalarConfig(
            (await db.collection("gameState").findOne({ _id: "current" as never })) as Record<
              string,
              unknown
            > | null
          ),
          gameConfig: scalarConfig(
            (await db.collection("gameConfig").findOne({ _id: "default" as never })) as Record<
              string,
              unknown
            > | null
          ),
        },
      },
    }
  );

  // In synthetic mode, materialize deterministic actors first, then evaluate coverage
  // from persisted sandbox counts (re-stamped after the turn loop for executed evidence).
  {
    if (actorMode === "synthetic") {
      const { materializeSyntheticActors } = await import("@/lib/sim/materializeSyntheticActors");
      const gameStateTurn = await db.collection<GameState>("gameState").findOne({ _id: "current" });
      const seeded = await materializeSyntheticActors(db, {
        seed,
        runId,
        turn: (gameStateTurn?.currentTurn as number | undefined) ?? 0,
      });
      log(
        `Seeded synthetic actors (seed=${seed}): ${seeded.characters} characters, ` +
          `${seeded.users} users, ${seeded.officials} official(s), ` +
          `${seeded.cabinetSeats} cabinet seat(s), ${seeded.statePartyCandidates} candidacies, ` +
          `${seeded.statePartyVotes} state-party votes, ${seeded.fedNominations} Fed nomination(s), ` +
          `${seeded.corporations} corporations`
      );
    }
    const { readActorPopulation } = await import("@/lib/sim/materializeSyntheticActors");
    const snapshot = await readActorPopulation(db, { mode: actorMode, preset });
    const manifest = evaluateActorCoverage(snapshot, new Date().toISOString());
    await simRuns.updateOne({ _id: runId }, { $set: { actorCoverage: manifest } });
    log(
      `Actor mode: ${actorMode} — ${manifest.mechanicCount - uncoveredEntries(manifest).length}` +
        `/${manifest.mechanicCount} mechanics covered ` +
        `(characters=${snapshot.characters} users=${snapshot.users} ` +
        `synthetic=${snapshot.syntheticCharacters}/${snapshot.syntheticUsers} ` +
        `candidates=${snapshot.statePartyCandidates} crisisDecided=${snapshot.crisisDecidedInteractions} ` +
        `wealthRows=${snapshot.wealthListRows} playerCorps=${snapshot.playerFoundedCorps})`
    );
    for (const warning of actorCoverageWarnings(manifest)) log(warning);
  }

  // Flag scoped countries with zero active NPPs so empty elections are explicit.
  {
    const scopeToCheck: string[] = electionScope
      ? [...electionScope]
      : isColdWarPreset
        ? [...ALL_COUNTRY_IDS]
        : [...SIM_HARNESS_COUNTRIES];
    const emptyCountries: string[] = [];
    for (const countryId of scopeToCheck) {
      const npps = await db.collection("npps").countDocuments({ countryId, retiredAt: null });
      if (npps === 0) emptyCountries.push(countryId);
    }
    if (emptyCountries.length) {
      log(
        `⚠ No NPP candidate supply for: ${emptyCountries.join(", ")} — ` +
          "their elections will resolve empty (see #3253)"
      );
      await simRuns.updateOne(
        { _id: runId },
        { $set: { emptyCandidateSupplyCountries: emptyCountries } }
      );
    }
  }

  const gameStateBefore = await db.collection<GameState>("gameState").findOne({ _id: "current" });
  const startTurn = (gameStateBefore?.currentTurn as number | undefined) ?? 0;
  try {
    const { prepareOpeningLedgerSnapshot } = await import("./openingLedgerSnapshot");
    const openingLedgerSnapshot = await prepareOpeningLedgerSnapshot(db, startTurn);
    await simRuns.updateOne({ _id: runId }, { $set: { openingLedgerSnapshot } });
    log(
      `Opening cash snapshot at turn ${startTurn}: ${openingLedgerSnapshot.accounts} accounts ` +
        `(${openingLedgerSnapshot.reused ? "reused" : "captured"})`
    );
    const { snapshotSectorInvestment, assertInvestmentTurnComplete } =
      await import("./sectorInvestmentSnapshot");
    const investmentSnapshotSource =
      sourceCommit !== undefined && source.executedCommit
        ? { runId, seed, codeVersion: source.executedCommit }
        : undefined;
    if (investmentSnapshots) {
      await snapshotSectorInvestment(
        db,
        investmentSnapshots,
        startTurn,
        investmentSnapshotSource,
        "opening-state"
      );
    }
    const targetTurn = startTurn + turns;
    let captureCentralBankCredibilityTurn:
      | (typeof import("./centralBankCredibilitySnapshot"))["captureCentralBankCredibilityTurn"]
      | undefined;
    let assertCredibilityPhasesCompleted:
      | (typeof import("./centralBankCredibilitySnapshot"))["assertCredibilityPhasesCompleted"]
      | undefined;
    if (sourceCommit !== undefined && (simTurnPhaseMode ?? "full") === "full") {
      if (!source.executedCommit) throw new Error("Credibility evidence requires a pinned source");
      ({ captureCentralBankCredibilityTurn, assertCredibilityPhasesCompleted } =
        await import("./centralBankCredibilitySnapshot"));
      const credibilityBankIds = await captureCentralBankCredibilityTurn(db, {
        runId,
        turn: startTurn,
        seed,
        codeVersion: source.executedCommit,
        observation:
          !existing?.centralBankCredibilityTelemetry ||
          existing.centralBankCredibilityTelemetry.expectedFirstTurn === startTurn
            ? "opening-state"
            : "completed-turn-state",
      });
      await simRuns.updateOne(
        { _id: runId },
        {
          $set: {
            centralBankCredibilityTelemetry: {
              schemaVersion: 1,
              expectedFirstTurn:
                existing?.centralBankCredibilityTelemetry?.expectedFirstTurn ?? startTurn,
              expectedLastTurn: targetTurn,
              bankIds: existing?.centralBankCredibilityTelemetry?.bankIds ?? credibilityBankIds,
            },
          },
        }
      );
    }
    // Retain complete crisis snapshots only for long, full, source-pinned 1991
    // sandbox runs. The collector itself also enforces the sandbox database.
    const crisisHorizonTelemetry =
      preset === "1991-default" &&
      turns >= 1700 &&
      (simTurnPhaseMode ?? "full") === "full" &&
      !cloneMode;
    let captureCrisisHorizonTurn:
      (typeof import("./crisisHorizonTelemetry"))["captureCrisisHorizonTurn"] | undefined;
    if (crisisHorizonTelemetry) {
      if (!source.executedCommit) throw new Error("Crisis horizon requires a source-pinned run");
      ({ captureCrisisHorizonTurn } = await import("./crisisHorizonTelemetry"));
      await db
        .collection("simCrisisHorizon")
        .createIndex({ runId: 1, turn: 1, defKey: 1 }, { unique: true });
      await simRuns.updateOne(
        { _id: runId },
        {
          $set: {
            crisisHorizonTelemetry: {
              schemaVersion: 1,
              expectedFirstTurn:
                existing?.crisisHorizonTelemetry?.expectedFirstTurn ?? startTurn + 1,
              expectedLastTurn: existing?.crisisHorizonTelemetry?.expectedLastTurn ?? targetTurn,
              families: 7,
            },
          },
        }
      );
    }
    log(`Advancing from turn ${startTurn} to turn ${targetTurn} (${turns} turns)`);

    let lastTurn = startTurn;
    let iterations = 0;
    let skippedSinceMs: number | null = null;
    while (lastTurn < targetTurn) {
      const result = await processTurn();
      iterations++;
      // A turn that "processed with N warning(s)" reports success=false but is
      // NOT a failure — warnings are informational (e.g. "characters received
      // action points"). Only abort on a genuine failure so a 120-turn A/B
      // isn't killed by a benign per-turn warning.
      // A turn stopped mid-flight leaves a crashed-turn marker. processTurn's
      // recovery path handles it correctly — it advances the clock past the
      // partial turn, clears the lock, and reports success:false with a warning
      // rather than re-running and double-applying. That is a recovery, not a
      // failure, and aborting the run on it makes pausing a 1000-turn sim
      // impossible: every checkpoint stop kills the next resume.
      const isCrashRecovery = /Recovered crashed turn/i.test(result.message ?? "");
      const isWarningOnly =
        /processed with \d+ warning/i.test(result.message ?? "") || isCrashRecovery;
      if (!result.success && !isWarningOnly) {
        throw new Error(`processTurn failed at turn ${lastTurn + 1}: ${result.message}`);
      }
      if (result.message.startsWith("Skipped:")) {
        // Another holder has the turn lock. In a dedicated sandbox DB that
        // holder is almost always a dead process from a mid-turn restart, so
        // don't busy-loop until TURN_LOCK_STALE_MS elapses. After 2 minutes,
        // mark the lock abandoned while preserving its phase history. The
        // turn recovery path needs that history to avoid replaying writes.
        skippedSinceMs ??= Date.now();
        if (Date.now() - skippedSinceMs > 2 * 60 * 1000) {
          log(
            `Turn lock held with no progress for 2m at turn ${lastTurn} — marking sandbox lock abandoned for phase recovery`
          );
          await db
            .collection<GameState>("gameState")
            .updateOne(
              { _id: "current", isProcessing: true },
              { $set: { processingAbandonedAt: new Date() } }
            );
          skippedSinceMs = null;
        } else {
          await new Promise((r) => setTimeout(r, 5000));
        }
        continue;
      }
      skippedSinceMs = null;
      lastTurn = result.turn;
      if (investmentSnapshots || captureCrisisHorizonTurn || captureCentralBankCredibilityTurn) {
        if (isCrashRecovery)
          throw new Error("Crashed turn invalidates the sandbox evidence interval");
        const [checkedState, completedLog] = await Promise.all([
          db
            .collection<GameState>("gameState")
            .findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
          db
            .collection<TurnLog>("turnLogs")
            .findOne(
              { turn: lastTurn },
              { projection: { turn: 1, phaseStatuses: 1 }, sort: { _id: -1 } }
            ),
        ]);
        assertInvestmentTurnComplete(lastTurn, checkedState?.currentTurn, completedLog);
        if (captureCentralBankCredibilityTurn) {
          assertCredibilityPhasesCompleted!(completedLog);
          await captureCentralBankCredibilityTurn(db, {
            runId,
            turn: lastTurn,
            seed,
            codeVersion: source.executedCommit!,
          });
        }
        if (investmentSnapshots) {
          await snapshotSectorInvestment(
            db,
            investmentSnapshots,
            lastTurn,
            investmentSnapshotSource
          );
        }
      }

      // Sim-harness-only snapshots (seats, corporations-by-country) for the
      // experiments report — deliberately NOT wired into the live
      // turnPhaseRegistry.ts, so there's zero behavior/write-volume change to
      // the live game. partyHistorySnapshot (party org) is already wired into
      // the registry and ran as part of processTurn() above — no separate
      // call needed for that one.
      await snapshotParliamentSeats(db, lastTurn);
      await snapshotCorporationsByCountry(db, lastTurn);

      // Drive bounded synthetic-actor actions per turn without failing on skips.
      if (actorMode === "synthetic") {
        const { driveSyntheticActors } = await import("@/lib/sim/driveSyntheticActors");
        await driveSyntheticActors(db, { seed, turn: lastTurn, now: new Date() });
      }
      if (captureCrisisHorizonTurn) {
        await captureCrisisHorizonTurn(db, {
          runId,
          turn: lastTurn,
          seed,
          codeVersion: source.executedCommit!,
        });
      }

      if (iterations % checkpointEvery === 0 || lastTurn >= targetTurn) {
        log(
          `turn ${lastTurn} (${lastTurn - startTurn}/${turns})` +
            (result.warnings.length ? ` — ${result.warnings.length} warning(s)` : "")
        );
      }
      // Persist every completed turn so the status mirror never reports stale turn progress.
      const progressUpdatedAt = new Date();
      await simRuns.updateOne(
        { _id: runId },
        {
          $set: completedTurnProgress(lastTurn, result, progressUpdatedAt),
        }
      );
    }

    // Re-stamp actor coverage post-loop from persisted execution counts.
    {
      const { readActorPopulation } = await import("@/lib/sim/materializeSyntheticActors");
      const snapshot = await readActorPopulation(db, { mode: actorMode, preset });
      const manifest = evaluateActorCoverage(snapshot, new Date().toISOString());
      await simRuns.updateOne({ _id: runId }, { $set: { actorCoverage: manifest } });
      log(
        `Actor coverage re-stamped: ${manifest.mechanicCount - uncoveredEntries(manifest).length}` +
          `/${manifest.mechanicCount} covered ` +
          `(crisisDecided=${snapshot.crisisDecidedInteractions} ` +
          `wealthRows=${snapshot.wealthListRows} playerCorps=${snapshot.playerFoundedCorps})`
      );
      for (const warning of actorCoverageWarnings(manifest)) log(warning);
    }

    await simRuns.updateOne(
      { _id: runId },
      { $set: { status: "completed", completedAt: new Date(), updatedAt: new Date() } }
    );
    log(`Run complete at turn ${lastTurn}.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await simRuns
      .updateOne(
        { _id: runId },
        { $set: { status: "failed", error: message, updatedAt: new Date() } }
      )
      .catch(() => {});
    throw err;
  }
}

if (hasFlag("help") || hasFlag("h")) {
  console.log(
    "Usage: SIM_MONGODB_URI=... npx tsx scripts/sim/runWorld.ts " +
      "--seed=<id> [--preset=2019-default] [--turns=500] [--db=<name>] [--autonomy=v3|v4] " +
      "[--run-id=<id>] [--checkpoint-every=10] " +
      "[--foreign-policy=off|shadow|active] [--foreign-policy-stage=votes|proposals|trade|support|war] " +
      "[--mode=full|elections-only|economy-only|macro-only] [--actors=pure-npp|synthetic] " +
      "[--npp-market-coverage=true|false] " +
      "[--npp-fragile-market-supply=true|false] " +
      "[--frontier-entry-experiment=true|false] " +
      "[--macro-growth] [--pre-iteration|--no-pre-iteration] [--preserve-player-rail] [--preserve-live-config] [--sector-investment-snapshots=<directory>] [--quiet]"
  );
  process.exit(0);
}

// getDb()'s pooled MongoClient (maxIdleTimeMS: 0, see src/lib/mongodb.ts) never
// idle-times-out, so the process would otherwise hang open forever after a
// successful run — explicit exit is required for a one-shot script.
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(`[sim:${runId}] FAILED:`, error);
    process.exit(1);
  });
