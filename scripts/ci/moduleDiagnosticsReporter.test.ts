import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import ModuleDiagnosticsReporter, {
  OPT_IN_ENV_VAR,
  buildModuleTimingRecord,
  collectModuleTimings,
  resolveDiagnosticsOutputPath,
} from "./moduleDiagnosticsReporter.mjs";

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "module-diag-reporter-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeFixtureModule(
  relativeModuleId: string,
  state: string,
  diagnostic: {
    collectDuration: number;
    duration: number;
    setupDuration: number;
    environmentSetupDuration: number;
    prepareDuration: number;
  } & Record<string, unknown>
) {
  return {
    relativeModuleId,
    moduleId: `/repo/${relativeModuleId}`,
    state: () => state,
    diagnostic: () => diagnostic,
  };
}

describe("ModuleDiagnosticsReporter", () => {
  it("stays a strict no-op unless explicitly opted in", () => {
    const dir = makeTempDir();
    const fixture = [
      makeFixtureModule("src/lib/sample.test.ts", "passed", {
        collectDuration: 12.34,
        duration: 4.56,
        setupDuration: 1.2,
        environmentSetupDuration: 0.5,
        prepareDuration: 0.4,
      }),
    ];

    expect(resolveDiagnosticsOutputPath({}, {}, dir)).toBeNull();
    expect(resolveDiagnosticsOutputPath({}, { [OPT_IN_ENV_VAR]: "   " }, dir)).toBeNull();

    const reporterWithoutEnv = new ModuleDiagnosticsReporter({ env: {} });
    reporterWithoutEnv.onInit({ config: { root: dir } });
    reporterWithoutEnv.onTestRunEnd(fixture);

    const reporterWithBlankEnv = new ModuleDiagnosticsReporter({
      env: { [OPT_IN_ENV_VAR]: "  " },
    });
    reporterWithBlankEnv.onInit({ config: { root: dir } });
    reporterWithBlankEnv.onTestRunEnd(fixture);

    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("extracts stable collect, test, setup, environment, and prepare timings in deterministic order", () => {
    const b = makeFixtureModule(
      "src/app/api/admin/country/[code]/settings/route.test.ts",
      "passed",
      {
        collectDuration: 2610.456,
        duration: 57.124,
        setupDuration: 14.5,
        environmentSetupDuration: 8.25,
        prepareDuration: 3.1,
        importDurations: { "should-be-ignored": { selfTime: 999 } },
      }
    );
    const a = makeFixtureModule("scripts/ci/balancedTestSequencer.test.ts", "passed", {
      collectDuration: 18.2,
      duration: 6.4,
      setupDuration: 2.1,
      environmentSetupDuration: 0,
      prepareDuration: 0,
    });

    const single = buildModuleTimingRecord(b);
    expect(single).toEqual({
      file: "src/app/api/admin/country/[code]/settings/route.test.ts",
      state: "passed",
      collectMs: 2610.46,
      testMs: 57.12,
      setupMs: 14.5,
      envMs: 8.25,
      prepareMs: 3.1,
      trackedMs: 2693.43,
    });
    expect("importDurations" in single).toBe(false);
    expect("totalMs" in single).toBe(false);

    // Simulates a second file in the same worker batch where Vitest zeroes env/prepare.
    const batchSecond = buildModuleTimingRecord(a);
    expect(batchSecond.trackedMs).toBe(26.7);

    const sorted = collectModuleTimings([b, a]);
    expect(sorted.map((entry) => entry.file)).toEqual([
      "scripts/ci/balancedTestSequencer.test.ts",
      "src/app/api/admin/country/[code]/settings/route.test.ts",
    ]);
  });

  it("writes the per-file JSON artifact when opted in via env var or outputFile option", () => {
    const dir = makeTempDir();
    const fixture = [
      makeFixtureModule("src/app/api/admin/country/[code]/settings/route.test.ts", "passed", {
        collectDuration: 2600,
        duration: 57,
        setupDuration: 15,
        environmentSetupDuration: 8,
        prepareDuration: 3,
      }),
    ];

    const envReporter = new ModuleDiagnosticsReporter({
      env: { [OPT_IN_ENV_VAR]: "artifacts/diag-env.json" },
    });
    envReporter.onInit({ config: { root: dir } });
    envReporter.onTestRunEnd(fixture);

    const envPayload = JSON.parse(
      fs.readFileSync(path.join(dir, "artifacts/diag-env.json"), "utf8")
    );
    expect(envPayload.schemaVersion).toBe(1);
    expect(typeof envPayload.generatedAt).toBe("string");
    expect(envPayload.modules).toEqual([
      {
        file: "src/app/api/admin/country/[code]/settings/route.test.ts",
        state: "passed",
        collectMs: 2600,
        testMs: 57,
        setupMs: 15,
        envMs: 8,
        prepareMs: 3,
        trackedMs: 2683,
      },
    ]);

    const optionOut = path.join(dir, "nested/diag-option.json");
    const optionReporter = new ModuleDiagnosticsReporter({
      outputFile: optionOut,
      env: { [OPT_IN_ENV_VAR]: "artifacts/ignored.json" },
    });
    optionReporter.onInit({ config: { root: dir } });
    optionReporter.onTestRunEnd(fixture);

    expect(fs.existsSync(optionOut)).toBe(true);
    expect(fs.existsSync(path.join(dir, "artifacts/ignored.json"))).toBe(false);
  });
});
