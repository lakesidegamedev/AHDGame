import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canRunTsgo,
  computeTier2Concurrency,
  resolveTypecheckEngine,
  runPool,
  shouldResetCache,
} from "./typecheck.mjs";

const GIB = 1024 ** 3;

describe("typecheck engine selection", () => {
  it("defaults to tsgo when installed", () => {
    expect(resolveTypecheckEngine({ hasTsgo: true, envEngine: undefined })).toBe("tsgo");
  });

  it("falls back to tsc when requested by flag, env var, or missing tsgo binary", () => {
    expect(resolveTypecheckEngine({ forceTscFlag: true, hasTsgo: true })).toBe("tsc");
    expect(resolveTypecheckEngine({ envEngine: "tsc", hasTsgo: true })).toBe("tsc");
    expect(resolveTypecheckEngine({ hasTsgo: false, envEngine: undefined })).toBe("tsc");
  });

  it("falls back when the launcher cannot run its native compiler", () => {
    const dir = mkdtempSync(join(tmpdir(), "ahd-typecheck-"));
    try {
      const launcher = join(dir, "tsgo.cjs");
      writeFileSync(launcher, 'throw new Error("Native platform package is missing");');
      expect(resolveTypecheckEngine({ hasTsgo: canRunTsgo(launcher) })).toBe("tsc");
      writeFileSync(launcher, 'process.exit(process.argv.includes("--version") ? 0 : 1);');
      expect(canRunTsgo(launcher)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("typecheck worker pool", () => {
  it("stops starting partitions while reporting a failure", async () => {
    const started: number[] = [];
    const jobs = [0, 1, 2].map((id) => ({
      id,
      run: async () => {
        started.push(id);
        return { code: id === 1 ? 1 : 0 };
      },
    }));

    await runPool(jobs, 2, async () => undefined);

    expect(started).toEqual([0, 1]);
  });
});

describe("typecheck cache reuse", () => {
  it("keeps the cache when the engine that wrote it matches", () => {
    expect(shouldResetCache({ clean: false, stampsEngine: "tsgo", engine: "tsgo" })).toBe(false);
  });

  it("discards a cache written by a different engine", () => {
    expect(shouldResetCache({ clean: false, stampsEngine: "tsc", engine: "tsgo" })).toBe(true);
    expect(shouldResetCache({ clean: false, stampsEngine: "tsgo", engine: "tsc" })).toBe(true);
  });

  it("discards a cache with no engine stamp, such as one written before tsgo existed", () => {
    expect(shouldResetCache({ clean: false, stampsEngine: undefined, engine: "tsgo" })).toBe(true);
  });

  it("discards the cache on an explicit clean", () => {
    expect(shouldResetCache({ clean: true, stampsEngine: "tsgo", engine: "tsgo" })).toBe(true);
  });
});

describe("typecheck tier-2 concurrency", () => {
  it("runs tsgo sequentially on 16 GiB CI runners to cap peak RSS", () => {
    expect(
      computeTier2Concurrency({
        engine: "tsgo",
        serialFlag: false,
        envConcurrency: undefined,
        totalMemBytes: 16 * GIB,
        cpuCount: 4,
      })
    ).toBe(1);
  });

  it("caps tsgo at 2 workers on high-memory machines and respects overrides", () => {
    expect(
      computeTier2Concurrency({
        engine: "tsgo",
        serialFlag: false,
        envConcurrency: undefined,
        totalMemBytes: 94 * GIB,
        cpuCount: 18,
      })
    ).toBe(2);
    expect(
      computeTier2Concurrency({
        engine: "tsgo",
        serialFlag: true,
        envConcurrency: "3",
        totalMemBytes: 94 * GIB,
        cpuCount: 18,
      })
    ).toBe(1);
    expect(
      computeTier2Concurrency({
        engine: "tsgo",
        serialFlag: false,
        envConcurrency: "3",
        totalMemBytes: 16 * GIB,
        cpuCount: 4,
      })
    ).toBe(3);
  });

  it("preserves legacy tsc concurrency sizing", () => {
    expect(
      computeTier2Concurrency({
        engine: "tsc",
        serialFlag: false,
        envConcurrency: undefined,
        totalMemBytes: 16 * GIB,
        cpuCount: 4,
      })
    ).toBe(3);
  });
});
