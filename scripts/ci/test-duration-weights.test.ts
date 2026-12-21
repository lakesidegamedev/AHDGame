import { describe, expect, it } from "vitest";
import { computeDurationWeights, parseVitestShardLog } from "./test-duration-weights.mjs";

describe("test-duration-weights parser", () => {
  it("parses Vitest v5 project-tagged, pipe-delimited, and legacy summary lines", () => {
    const log = [
      "2026-12-20T23:00:33.231Z  ✓  fast  src/lib/logistics/sourcing.test.ts (87 tests) 62ms",
      " \x1b[32m✓\x1b[39m |isolated| src/lib/cron.test.ts (54 tests) 11977ms",
      " ✓ src/lib/analytics/capture.test.ts (24 tests) 30170ms",
      " ✓ src/not-a-duration.test.ts (3 tests) unknown",
    ].join("\n");

    expect(parseVitestShardLog(log)).toEqual([
      { path: "src/lib/logistics/sourcing.test.ts", durationMs: 62 },
      { path: "src/lib/cron.test.ts", durationMs: 11977 },
      { path: "src/lib/analytics/capture.test.ts", durationMs: 30170 },
    ]);
  });

  it("computes rounded medians for files sampled at least twice with median >= 500ms", () => {
    const weights = computeDurationWeights([
      "✓  fast  src/lib/a.test.ts (10 tests) 1240ms\n✓  fast  src/lib/fast.test.ts (4 tests) 80ms",
      "✓  isolated  src/lib/a.test.ts (10 tests) 1380ms\n✓  isolated  src/lib/single.test.ts (2 tests) 900ms",
    ]);

    expect(weights).toEqual({
      "src/lib/a.test.ts": 1300,
    });
  });
});
