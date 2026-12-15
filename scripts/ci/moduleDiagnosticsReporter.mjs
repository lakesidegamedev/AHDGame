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
 * @param {{ outputFile?: string, env?: Record<string, string | undefined> }} [options]
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [rootDir]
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
 * Extract disjoint per-file phase timings from Vitest's TestModule.diagnostic().
 * Note: Vitest attaches envMs/prepareMs to the first file in each worker batch,
 * so use collectMs + setupMs + testMs for batch-independent per-file weights.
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
  /**
   * @param {{ outputFile?: string, env?: Record<string, string | undefined> }} [options]
   */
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
