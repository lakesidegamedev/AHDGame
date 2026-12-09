import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  findDuplicateClusters,
  findRegressions,
  groupDuplicateClusters,
  lowerBaseline,
  normalizedLines,
  scanRepo,
  type DuplicateBaseline,
} from "./duplicateCodeRatchet";
import { readBaseline } from "./ratchetBaseline";

const block = Array.from({ length: 35 }, (_, index) => `const value${index} = ${index};`).join(
  "\n"
);

describe("duplicate code", () => {
  it("normalizes formatting and strips multiline comments and type headers", () => {
    expect(
      normalizedLines(
        "a.ts",
        [
          'import {\n  values,\n} from "./values";',
          'export type {\n  Row,\n} from "./row";',
          "export type Result = {\n  value: string;\n};",
          '  const   url = "https://example.com"; // a comment',
          "  const pattern = /[//]/; /* another\n comment */ ",
          "const template = `\n// preserve literal text\n${url} /* preserve this too */\n`;",
          "const /* inline */ value = 3;",
          "",
        ].join("\n")
      )
    ).toEqual([
      'const url = "https://example.com";',
      "const pattern = /[//]/;",
      "const template = `",
      "// preserve literal text",
      "${url} /* preserve this too */",
      "`;",
      "const value = 3;",
    ]);
  });

  it("finds matching windows across files despite comments, headers and line offsets", () => {
    const clusters = findDuplicateClusters([
      [
        "b.ts",
        `import { other } from "./other";\n${block.replaceAll("const ", "  const   ")}\n// end\n`,
      ],
      ["a.ts", `const start = 1;\n\n${block}\nconst end = 2;`],
      ["c.ts", block.split("\n").slice(1).join("\n")],
    ]);
    expect(Object.values(clusters)).toEqual([["a.ts", "b.ts"]]);
    expect(findDuplicateClusters([["same.ts", `${block}\n${block}`]])).toEqual({});
  });

  it("rejects an added file or window and allows a duplicate cluster to shrink", () => {
    const baseline = {
      note: "Fixture",
      clusters: groupDuplicateClusters({
        window: ["a.ts", "b.ts", "c.ts"],
        removed: ["a.ts", "b.ts"],
      }),
    };
    const current = { window: ["a.ts", "c.ts", "d.ts"], new: ["a.ts", "b.ts"] };
    expect(findRegressions(baseline, current)).toEqual([
      "a.ts and c.ts and d.ts (window)",
      "a.ts and b.ts (new)",
    ]);
    expect(lowerBaseline(baseline, current).clusters).toEqual([
      { files: ["a.ts", "c.ts"], windows: ["window"] },
    ]);
    expect(findRegressions(baseline, { window: ["b.ts", "c.ts"] })).toEqual([]);
  });

  it("stays within the repository baseline", () => {
    expect(findRegressions(readBaseline<DuplicateBaseline>(BASELINE_PATH), scanRepo())).toEqual([]);
  });
});
