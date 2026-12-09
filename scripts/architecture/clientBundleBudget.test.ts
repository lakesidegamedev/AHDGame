import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  findClientLeaks,
  findRegressions,
  scanRepo,
  type ClientBundleBaseline,
} from "./clientBundleBudget";
import { readBaseline } from "./ratchetBaseline";
import { LARGE_JSON_BYTES } from "./ratchetSource";

describe("client import budget", () => {
  it("blocks direct runtime imports and reexports of large JSON and repositories", ({
    onTestFinished,
  }) => {
    const root = mkdtempSync(join(tmpdir(), "client-import-budget-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "src/data"), { recursive: true });
    for (const [file, bytes] of [
      ["large.json", LARGE_JSON_BYTES + 1],
      ["exact.json", LARGE_JSON_BYTES],
    ] as const) {
      const target = join(root, "src/data", file);
      writeFileSync(target, "");
      truncateSync(target, bytes);
    }
    const file = "src/app/Client.tsx";
    const source = [
      "/* a comment */",
      '"use strict";',
      "'use client';",
      'import large from "@/data/large.json";',
      'import allowed from "../data/exact.json";',
      'import type { Row } from "@/lib/db/repositories/types";',
      'import { type Other } from "@/lib/db/repositories/other";',
      'import { get } from "@/lib/db/repositories/read";',
      'export { write } from "../lib/db/repositories/write";',
      'const lazy = import("@/lib/db/repositories/lazy");',
    ].join("\n");
    expect(findClientLeaks(root, file, source)).toEqual([
      `${file} -> src/data/large.json`,
      `${file} -> src/lib/db/repositories/read`,
      `${file} -> src/lib/db/repositories/write`,
    ]);
    expect(findClientLeaks(root, file, `const x = 1;\n${source}`)).toEqual([]);
    expect(
      findClientLeaks(root, file, source.replace("'use client';", "// 'use client';"))
    ).toEqual([]);
  });

  it("reports only new static leaks", () => {
    expect(
      findRegressions({ note: "Fixture", staticLeaks: ["A -> B"] }, ["A -> B", "C -> D"])
    ).toEqual(["C -> D"]);
  });

  it("stays within the repository baseline", () => {
    expect(findRegressions(readBaseline<ClientBundleBaseline>(BASELINE_PATH), scanRepo())).toEqual(
      []
    );
  });
});
