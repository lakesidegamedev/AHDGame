import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  largeJsonTarget,
  listSourceFiles,
  parseSource,
  valueImportSpecifier,
} from "./ratchetSource";

export const BASELINE_PATH = "scripts/architecture/buildSurfaceRatchet.baseline.json";

const METRICS = ["apiRoutes", "pages", "largeStaticJsonImports"] as const;
export type BuildSurface = Record<(typeof METRICS)[number], number>;

export interface BuildSurfaceBaseline extends BuildSurface {
  note: string;
}

export function countLargeJsonImports(root: string, file: string, source: string): number {
  if (!/\.json["']/.test(source)) return 0;
  let count = 0;
  for (const statement of parseSource(file, source).statements) {
    const specifier = valueImportSpecifier(statement);
    if (specifier && largeJsonTarget(root, file, specifier)) count++;
  }
  return count;
}

export function scanRepo(root = process.cwd()): BuildSurface {
  const counts: BuildSurface = { apiRoutes: 0, pages: 0, largeStaticJsonImports: 0 };
  for (const file of listSourceFiles(root, "src", /\.tsx?$/)) {
    if (file.startsWith("src/app/api/") && file.endsWith("/route.ts")) counts.apiRoutes++;
    if (file.startsWith("src/app/") && file.endsWith("/page.tsx")) counts.pages++;
    counts.largeStaticJsonImports += countLargeJsonImports(
      root,
      file,
      readFileSync(join(root, file), "utf8")
    );
  }
  return counts;
}

export function findRegressions(baseline: BuildSurface, current: BuildSurface): string[] {
  return METRICS.filter((metric) => current[metric] > baseline[metric]).map(
    (metric) => `${metric}: ${baseline[metric]} -> ${current[metric]}`
  );
}

export function lowerBaseline(
  baseline: BuildSurfaceBaseline,
  current: BuildSurface
): BuildSurfaceBaseline {
  const lowered = { ...baseline };
  for (const metric of METRICS) lowered[metric] = Math.min(baseline[metric], current[metric]);
  return lowered;
}
