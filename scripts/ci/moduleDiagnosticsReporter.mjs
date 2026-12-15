import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const OPT_IN_ENV_VAR = "VITEST_MODULE_DIAGNOSTICS_FILE";

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function roundMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value * 100) / 100;
}

/**
 * Resolve the opt-in JSON output file path.
 * Returns null unless explicitly opted in via options.outputFile or VITEST_MODULE_DIAGNOSTICS_FILE.
 */
export function resolveDiagnosticsOutputPath(
  options = {},
  env = process.env,
  rootDir = process.cwd()
) {
  const rawOption = typeof options?.outputFile === "string" ? options.outputFile.trim() : "";
  const rawEnv = typeof env?.[OPT_IN_ENV_VAR] === "string" ? env[OPT_IN_ENV_VAR].trim() : "";
  const selected = rawOption || rawEnv;
  if (!selected) {
    return null;
  }
  return path.resolve(rootDir, selected);
}

/**
 * Extract per-file timings from Vitest's stable TestModule.diagnostic() fields.
 *
 * Interval semantics in installed Vitest 5.1.1 (disjoint per file, zero nested
 * double-counting; `*FetchDuration` stays internal to `setupDuration`/`collectDuration`):
 * - `envMs` (`environmentSetupDuration`): environment init in `setupBaseEnvironment`,
 *   run before `prepareStart` (explicitly subtracted from `prepare` in VM pools).
 *   In reused workers, Vitest caches `_environmentTime` and attaches it on each
 *   subsequent batch's first file (`base.C2su7_N0.js`, `index.Da_szXbS.js`).
 * - `prepareMs` (`prepareDuration`): worker-turn harness init closing before
 *   `startTests`; recorded on the batch's first file and zeroed for later files.
 * - `setupMs` (`setupDuration`): per-file `setupFiles` execution inside `collectTests`.
 * - `collectMs` (`collectDuration`): module Vite transform/import and suite
 *   registration after `setupDuration` completes.
 * - `testMs` (`duration`): test and hook execution inside `runSuite` after collection.
 * - `trackedMs`: Vitest's `trackedFileTime` sum of the five disjoint phases for
 *   that module record; includes batch-first `envMs`/`prepareMs`, so use
 *   `collectMs + setupMs + testMs` for batch-independent per-file weights.
 */
export function buildModuleTimingRecord(testModule) {
  const diagnostic = typeof testModule?.diagnostic === "function" ? testModule.diagnostic() : {};
  const collectDuration = roundMs(diagnostic?.collectDuration);
  const testDuration = roundMs(diagnostic?.duration);
  const setupDuration = roundMs(diagnostic?.setupDuration);
  const envDuration = roundMs(diagnostic?.environmentSetupDuration);
  const prepareDuration = roundMs(diagnostic?.prepareDuration);
  const rawFile =
    typeof testModule?.relativeModuleId === "string" && testModule.relativeModuleId.length > 0
      ? testModule.relativeModuleId
      : typeof testModule?.moduleId === "string"
        ? testModule.moduleId
        : "";
  const state = typeof testModule?.state === "function" ? testModule.state() : "unknown";

  return {
    file: toPosix(rawFile),
    state,
    collectMs: collectDuration,
    testMs: testDuration,
    setupMs: setupDuration,
    envMs: envDuration,
    prepareMs: prepareDuration,
    trackedMs: roundMs(
      envDuration + setupDuration + collectDuration + prepareDuration + testDuration
    ),
  };
}

/**
 * Collect deterministic per-file diagnostic records across executed test modules.
 */
export function collectModuleTimings(testModules = []) {
  return [...testModules]
    .map((testModule) => buildModuleTimingRecord(testModule))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Opt-in Vitest Reporter emitting per-file collect, test, setup, environment,
 * and worker preparation timings from TestModule.diagnostic().
 */
export default class ModuleDiagnosticsReporter {
  constructor(options = {}) {
    this.options = options;
    this.ctx = undefined;
  }

  onInit(ctx) {
    this.ctx = ctx;
  }

  onTestRunEnd(testModules = []) {
    const rootDir = this.ctx?.config?.root ?? process.cwd();
    const env = this.options?.env ?? process.env;
    const outputPath = resolveDiagnosticsOutputPath(this.options, env, rootDir);
    if (!outputPath) {
      return;
    }

    const payload = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      modules: collectModuleTimings(testModules),
    };
    mkdirSync(path.dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
}
