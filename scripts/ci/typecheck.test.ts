import { describe, expect, it } from "vitest";
import { computeTier2Concurrency, resolveTypecheckEngine } from "./typecheck.mjs";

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
