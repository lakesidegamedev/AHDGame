import path from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";
import {
  buildGlobPatterns,
  classifyTestFile,
  discoverTestFiles,
  partitionTestFiles,
} from "./testIsolation";

const repoRoot = path.resolve(import.meta.dirname, "../..");

describe("Vitest isolation partition", () => {
  const discovered = discoverTestFiles(repoRoot);
  const partition = partitionTestFiles(repoRoot);

  it("keeps fast and isolated partitions strictly disjoint and complete", () => {
    const fastSet = new Set(partition.fast);
    const isolatedSet = new Set(partition.isolated);

    const overlap = partition.fast.filter((file) => isolatedSet.has(file));
    expect(overlap).toEqual([]);
    expect(fastSet.size + isolatedSet.size).toBe(discovered.length);

    const covered = new Set([...partition.fast, ...partition.isolated]);
    const missing = discovered.filter((file) => !covered.has(file));
    expect(missing).toEqual([]);
  });

  it("matches every partitioned file with buildGlobPatterns including catch-all routes", () => {
    const fastMatched = globSync(buildGlobPatterns(partition.fast), { cwd: repoRoot }).sort();
    const isolatedMatched = globSync(buildGlobPatterns(partition.isolated), {
      cwd: repoRoot,
    }).sort();

    expect(fastMatched).toEqual(partition.fast);
    expect(isolatedMatched).toEqual(partition.isolated);
    expect(isolatedMatched).toContain("src/app/api/ask-drawer/[...path]/route.test.ts");
  });

  it("classifies pure unit tests as fast and mocked/DOM/env/integration suites as isolated", () => {
    expect(
      classifyTestFile(
        "src/lib/api/validate.test.ts",
        'import { describe, it, expect } from "vitest";'
      )
    ).toBe("fast");

    expect(
      classifyTestFile("src/lib/example.test.ts", 'vi.mock("@/lib/db/mongo", () => ({}));')
    ).toBe("isolated");

    expect(
      classifyTestFile(
        "src/lib/example.test.ts",
        "// @vitest-" + 'environment jsdom\nimport { describe } from "vitest";'
      )
    ).toBe("isolated");

    expect(classifyTestFile("src/lib/example.test.ts", 'process.env.FEATURE_FLAG = "1";')).toBe(
      "isolated"
    );

    expect(
      classifyTestFile(
        "src/components/Foo.test.tsx",
        'import { render } from "@testing-library/react";'
      )
    ).toBe("isolated");

    expect(
      classifyTestFile(
        "src/lib/admin/resetGameWorld.integration.test.ts",
        'import { describe } from "vitest";'
      )
    ).toBe("isolated");
  });
});
