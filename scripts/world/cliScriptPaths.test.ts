import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../", import.meta.url);

describe("documented CLI commands", () => {
  it.each([
    ["scripts/world/bootstrap-safe.ts", 6],
    ["scripts/geo/build-es-geo.mjs", 1],
  ])("%s points to existing scripts", (file, commandCount) => {
    const source = readFileSync(new URL(file, root), "utf8");
    const scriptPaths = source
      .split("\n")
      .filter((line) => line.includes("tsx scripts/") || line.includes("node scripts/"))
      .map((line) => line.split(" ").find((word) => word.startsWith("scripts/"))!);

    expect(scriptPaths).toHaveLength(commandCount);
    for (const scriptPath of scriptPaths) {
      expect(existsSync(new URL(scriptPath, root)), scriptPath).toBe(true);
    }
  });
});
