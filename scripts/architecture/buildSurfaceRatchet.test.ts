import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  findRegressions,
  lowerBaseline,
  scanRepo,
  type BuildSurfaceBaseline,
} from "./buildSurfaceRatchet";
import { readBaseline } from "./ratchetBaseline";
import { LARGE_JSON_BYTES } from "./ratchetSource";

describe("build surface", () => {
  it("counts routes, pages and static value imports above 100 KiB", ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "build-surface-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const write = (file: string, source = "") => {
      const target = join(root, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
      return target;
    };
    write("src/app/api/example/route.ts");
    write("src/app/api/example/route.test.ts");
    write("src/app/__tests__/fake/page.tsx");
    write("src/app/other/route.ts");
    write(
      "src/app/page.tsx",
      [
        'import large from "@/data/large.json";',
        'import {\n big as another,\n} from "../data/large.json";',
        'import exact from "../data/exact.json";',
        'import type { Large } from "../data/large.json";',
        'export { default } from "../data/large.json";',
        'const lazy = import("../data/large.json");',
        '// import comment from "../data/large.json";',
      ].join("\n")
    );
    write("src/app/page.test.tsx", 'import large from "@/data/large.json";');
    truncateSync(write("src/data/large.json"), LARGE_JSON_BYTES + 1);
    truncateSync(write("src/data/exact.json"), LARGE_JSON_BYTES);
    expect(scanRepo(root)).toEqual({ apiRoutes: 1, pages: 1, largeStaticJsonImports: 2 });
  });

  it("enforces each metric independently and only lowers counts", () => {
    const baseline = { note: "Fixture", apiRoutes: 3, pages: 2, largeStaticJsonImports: 4 };
    const current = { apiRoutes: 2, pages: 3, largeStaticJsonImports: 5 };
    expect(findRegressions(baseline, current)).toEqual([
      "pages: 2 -> 3",
      "largeStaticJsonImports: 4 -> 5",
    ]);
    expect(lowerBaseline(baseline, current)).toEqual({ ...baseline, apiRoutes: 2 });
    expect(findRegressions(baseline, { ...baseline, apiRoutes: 4 })).toEqual(["apiRoutes: 3 -> 4"]);
  });

  it("stays within the repository baseline", () => {
    expect(findRegressions(readBaseline<BuildSurfaceBaseline>(BASELINE_PATH), scanRepo())).toEqual(
      []
    );
  });
});
