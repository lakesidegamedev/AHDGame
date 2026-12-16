import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function readBaseline<T>(file: string, root = process.cwd()): T {
  return JSON.parse(readFileSync(join(root, file), "utf8")) as T;
}

export function addedEntries(baseline: readonly string[], current: readonly string[]): string[] {
  const allowed = new Set(baseline);
  return current.filter((entry) => !allowed.has(entry));
}

export function retainEntries(baseline: readonly string[], current: readonly string[]): string[] {
  const found = new Set(current);
  return baseline.filter((entry) => found.has(entry));
}

export function runRatchet<Baseline, Current>(options: {
  name: string;
  file: string;
  scan: () => Current;
  findRegressions: (baseline: Baseline, current: Current) => string[];
  lowerBaseline: (baseline: Baseline, current: Current) => Baseline;
}): void {
  const mode = process.argv[2] ?? "check";
  if (mode !== "check" && mode !== "lower") {
    console.error(`Unknown mode ${mode}. Use check or lower.`);
    process.exitCode = 1;
    return;
  }

  const baseline = readBaseline<Baseline>(options.file);
  const current = options.scan();
  if (mode === "lower") {
    writeFileSync(
      options.file,
      JSON.stringify(options.lowerBaseline(baseline, current), null, 2) + "\n"
    );
    console.log(`Updated ${options.file}.`);
    return;
  }

  const regressions = options.findRegressions(baseline, current);
  if (regressions.length) {
    console.error(`${options.name} ratchet failed:\n${regressions.join("\n")}`);
    process.exitCode = 1;
    return;
  }

  console.log(`${options.name} ratchet passed.`);
}
