import { describe, expect, it } from "vitest";
import { findCeilingViolations, hasUseClientDirective } from "./procstats";

describe("procstats helpers", () => {
  it("detects leading use client directives without matching later comments", () => {
    expect(hasUseClientDirective('"use client";\nimport React from "react";')).toBe(true);
    expect(hasUseClientDirective("\n  'use client';\nexport function A() {}")).toBe(true);
    expect(hasUseClientDirective('import fs from "node:fs";\n// "use client"')).toBe(false);
  });

  it("reports only metrics exceeding configured ceiling limits", () => {
    const report = {
      surface: {
        apiRoutes: 1578,
        pages: 235,
        largeStaticJsonImports: 7,
        circularImports: 1,
        unreferencedAdminRoutes: 87,
        useClientFiles: 2010,
        knipBaselineFiles: 329,
        knipBaselineDependencies: 1,
        duplicateClustersBaseline: 42,
        turnMongoLoopsBaseline: 605,
        turnMongoLoopsLive: 384,
      },
      clientEager: {
        moduleCount: 107,
        clientModuleCount: 25,
        sourceBytes: 440_000,
        clientSourceBytes: 140_000,
        dynamicOnlyCount: 7,
        topModules: [],
      },
      publicAssets: {
        totalBytes: 60_000_000,
        fileCount: 500,
        byTopDir: [],
        largestFiles: [],
      },
    };

    const ceilings = {
      apiRoutes: 1578,
      pages: 235,
      largeStaticJsonImports: 7,
      circularImports: 1,
      useClientFiles: 2015,
      eagerClientSourceBytes: 450_000,
      publicAssetsBytes: 62_914_560,
    };

    expect(findCeilingViolations(report, ceilings)).toEqual([]);
    expect(
      findCeilingViolations(report, { ...ceilings, largeStaticJsonImports: 0, circularImports: 0 })
    ).toEqual(["largeStaticJsonImports: 7 > ceiling 0", "circularImports: 1 > ceiling 0"]);
  });
});
