import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SECTOR_DIR = join(ROOT, "src/app/corporation/[id]/sector/[sectorId]");
const EXTRA_FILES = [join(ROOT, "src/components/unions/OrganizeSectorAction.tsx")];

function walkTsx(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walkTsx(p);
    return name.endsWith(".tsx") && !name.includes(".test.") ? [p] : [];
  });
}

describe("sector detail typography tokens", () => {
  it("uses only text-* classes defined in globals.css or Tailwind palettes", () => {
    const css = readFileSync(join(ROOT, "src/app/globals.css"), "utf8");
    const defined = new Set([
      "white",
      "black",
      "transparent",
      "current",
      "inherit",
      "left",
      "center",
      "right",
      "justify",
      "start",
      "end",
      "wrap",
      "nowrap",
      "balance",
      "pretty",
      "ellipsis",
      "clip",
    ]);
    for (const m of css.matchAll(/--text-([a-z0-9-]+):/g)) defined.add(m[1]!);
    for (const m of css.matchAll(/--color-([a-z0-9-]+):/g)) defined.add(m[1]!);
    for (const m of css.matchAll(/--text-color-([a-z0-9-]+):/g)) defined.add(m[1]!);

    const palettes = [
      "slate",
      "gray",
      "zinc",
      "neutral",
      "stone",
      "red",
      "orange",
      "amber",
      "yellow",
      "lime",
      "green",
      "emerald",
      "teal",
      "cyan",
      "sky",
      "blue",
      "indigo",
      "violet",
      "purple",
      "fuchsia",
      "pink",
      "rose",
    ];

    const files = [...walkTsx(SECTOR_DIR), ...EXTRA_FILES];
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      source.split("\n").forEach((line, idx) => {
        for (const m of line.matchAll(/\btext-([a-z0-9-]+)(?:\/\d+)?\b/g)) {
          const tok = m[1]!;
          if (defined.has(tok)) continue;
          if (palettes.some((p) => tok.startsWith(`${p}-`))) continue;
          offenders.push(`${relative(ROOT, file)}:${idx + 1} text-${tok}`);
        }
      });
    }

    expect(offenders).toEqual([]);
  });
});
