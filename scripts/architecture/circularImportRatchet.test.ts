import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  findCycles,
  findRegressions,
  lowerBaseline,
  resolveImport,
  scanRepo,
  valueImports,
  type CircularImportBaseline,
} from "./circularImportRatchet";
import { readBaseline } from "./ratchetBaseline";

describe("circular imports", () => {
  it("extracts runtime imports and reexports across multiline declarations", () => {
    const source = [
      'import type { Foo } from "./type";',
      'import { type Foo } from "./inline-type";',
      'export type * from "./export-type";',
      'export { type Foo } from "./export-inline-type";',
      'import Default, { type Foo } from "./default-and-type";',
      'import {\n type Foo,\n bar,\n} from /* trivia */ "@/bar";',
      'export * as values from "./values";',
      'import "./side-effect";',
      'const dynamic = import("./dynamic");',
      '/*\nexport { nothing } from "./comment";\n*/',
      'const template = `\nimport "./template";\n`;',
    ].join("\n");
    expect(valueImports("src/a.ts", source)).toEqual([
      "./default-and-type",
      "@/bar",
      "./values",
      "./side-effect",
    ]);
  });

  it("resolves aliases, relative imports, explicit extensions and indexes", () => {
    const files = new Set(["src/lib/index.ts", "src/lib/child.tsx", "src/shared/value.mts"]);
    expect(resolveImport(files, "src/main.ts", "@/lib")).toBe("src/lib/index.ts");
    expect(resolveImport(files, "src/main.ts", "./lib/child.tsx")).toBe("src/lib/child.tsx");
    expect(resolveImport(files, "src/lib/child.tsx", "../shared/value")).toBe(
      "src/shared/value.mts"
    );
    expect(resolveImport(files, "src/main.ts", "@shared/value.mjs")).toBe("src/shared/value.mts");
    expect(resolveImport(files, "src/main.ts", "react")).toBeUndefined();
  });

  it("finds overlapping cycles as one component and detects self imports", () => {
    const graph = new Map([
      ["c", ["a", "leaf"]],
      ["a", ["b"]],
      ["b", ["a", "c"]],
      ["leaf", []],
      ["self", ["self"]],
    ]);
    expect(findCycles(graph)).toEqual(["a | b | c", "self"]);
  });

  it("rejects new and expanded components and lowers removed components", () => {
    const baseline = { note: "Fixture", cycles: ["a | b", "u | v"] };
    const current = ["a | b | c", "x | y"];
    expect(findRegressions(baseline, current)).toEqual(current);
    expect(lowerBaseline(baseline, ["a | b", ...current]).cycles).toEqual(["a | b"]);
  });

  it("stays within the repository baseline", () => {
    expect(
      findRegressions(readBaseline<CircularImportBaseline>(BASELINE_PATH), scanRepo())
    ).toEqual([]);
  });
});
