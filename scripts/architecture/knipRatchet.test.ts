import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  findRegressions,
  lowerBaseline,
  parseKnipOutput,
  scanRepo,
  type KnipBaseline,
} from "./knipRatchet";
import { readBaseline } from "./ratchetBaseline";

const baseline: KnipBaseline = {
  note: "Fixture",
  files: ["src/old.ts", "src/spare.ts"],
  dependencies: ["old-package"],
  dependencyCount: 1,
};

describe("Knip report parsing", () => {
  it("ignores banner text and sorts and deduplicates results", () => {
    const issues = [
      { file: "src/z.ts", files: [{ name: "src/z.ts" }], dependencies: [] },
      { file: "src/a.ts", files: [{ name: "src/a.ts" }], dependencies: [] },
      { file: "package.json", files: [], dependencies: [{ name: "unused" }, { name: "unused" }] },
    ];
    expect(parseKnipOutput(`A banner\n${JSON.stringify({ issues })}\n`)).toEqual({
      files: ["src/a.ts", "src/z.ts"],
      dependencies: ["unused"],
    });
    expect(parseKnipOutput('{"issues":[]}')).toEqual({ files: [], dependencies: [] });
  });

  it("rejects missing and malformed reports", () => {
    expect(() => parseKnipOutput("I could not load Knip")).toThrow("JSON report");
    expect(() => parseKnipOutput('{"files":[]}')).toThrow();
    expect(() => parseKnipOutput('{"issues":[{"files":[],"dependencies":[{}]}]}')).toThrow();
  });
});

describe("Knip production ratchet", () => {
  it("reports replacements even when the totals stay flat or fall", () => {
    expect(
      findRegressions(baseline, { files: ["src/new.ts"], dependencies: ["new-package"] })
    ).toEqual(["Unused file: src/new.ts", "Unused dependency: new-package"]);
    expect(
      findRegressions(baseline, {
        files: [...baseline.files, "src/new.ts"],
        dependencies: [...baseline.dependencies, "new-package"],
      })
    ).toContain("Unused files: 2 -> 3");
    expect(findRegressions({ ...baseline, dependencyCount: 0 }, baseline)).toContain(
      "Unused dependencies: 0 -> 1"
    );
  });

  it("drops cleared issues without introducing new entries", () => {
    expect(
      lowerBaseline(baseline, {
        files: ["src/spare.ts", "src/new.ts"],
        dependencies: ["new-package"],
      })
    ).toEqual({
      note: baseline.note,
      files: ["src/spare.ts"],
      dependencies: [],
      dependencyCount: 0,
    });
  });

  it("stays within the production baseline and recognizes runtime libraries", () => {
    const current = scanRepo();
    for (const library of ["recharts", "react-markdown", "posthog-js", "@aws-sdk/client-s3"]) {
      expect(current.dependencies).not.toContain(library);
    }
    expect(findRegressions(readBaseline<KnipBaseline>(BASELINE_PATH), current)).toEqual([]);
  }, 120_000);
});
