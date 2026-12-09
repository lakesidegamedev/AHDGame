import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { addedEntries, retainEntries } from "./ratchetBaseline";

export const BASELINE_PATH = "scripts/architecture/knipRatchet.baseline.json";

export interface KnipIssues {
  files: string[];
  dependencies: string[];
}

export interface KnipBaseline extends KnipIssues {
  note: string;
  dependencyCount: number;
}

const namedIssue = z.object({ name: z.string().min(1) });
const report = z.object({
  issues: z.array(z.object({ files: z.array(namedIssue), dependencies: z.array(namedIssue) })),
});

export function parseKnipOutput(stdout: string): KnipIssues {
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("Knip did not emit a JSON report.");
  const { issues } = report.parse(JSON.parse(stdout.slice(start)));
  return {
    files: [...new Set(issues.flatMap((issue) => issue.files.map(({ name }) => name)))].sort(),
    dependencies: [
      ...new Set(issues.flatMap((issue) => issue.dependencies.map(({ name }) => name))),
    ].sort(),
  };
}

export function scanRepo(root = process.cwd()): KnipIssues {
  const directory = mkdtempSync(join(tmpdir(), "knip-ratchet-"));
  const output = join(directory, "stdout");
  let stdout: number | undefined;
  try {
    stdout = openSync(output, "w");
    const result = spawnSync(
      "npx",
      [
        "--no-install",
        "knip",
        "--production",
        "--include",
        "files,dependencies",
        "--reporter",
        "json",
      ],
      { cwd: root, stdio: ["ignore", stdout, "inherit"], timeout: 110_000 }
    );
    if (result.error) throw result.error;
    // Knip exits 1 when it successfully reports unused code.
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(`Knip failed (${result.status ?? result.signal}).`);
    }
    const issues = parseKnipOutput(readFileSync(output, "utf8"));
    if (result.status === 1 && issues.files.length === 0 && issues.dependencies.length === 0) {
      throw new Error("Knip exited with an empty report.");
    }
    return issues;
  } finally {
    if (stdout !== undefined) closeSync(stdout);
    rmSync(directory, { recursive: true, force: true });
  }
}

export function findRegressions(baseline: KnipBaseline, current: KnipIssues): string[] {
  const regressions = [
    ...addedEntries(baseline.files, current.files).map((file) => `Unused file: ${file}`),
    ...addedEntries(baseline.dependencies, current.dependencies).map(
      (dep) => `Unused dependency: ${dep}`
    ),
  ];
  if (current.files.length > baseline.files.length) {
    regressions.push(`Unused files: ${baseline.files.length} -> ${current.files.length}`);
  }
  if (current.dependencies.length > baseline.dependencyCount) {
    regressions.push(
      `Unused dependencies: ${baseline.dependencyCount} -> ${current.dependencies.length}`
    );
  }
  return regressions;
}

export function lowerBaseline(baseline: KnipBaseline, current: KnipIssues): KnipBaseline {
  const dependencies = retainEntries(baseline.dependencies, current.dependencies);
  return {
    ...baseline,
    files: retainEntries(baseline.files, current.files),
    dependencies,
    dependencyCount: Math.min(baseline.dependencyCount, dependencies.length),
  };
}
