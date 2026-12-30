import fs from "node:fs";
import path from "node:path";

/**
 * Pure-code unit tests that still mutate shared module-level state when
 * sharing a worker module graph. Add entries here with the state reason.
 */
export const ISOLATED_ALLOWLIST: ReadonlySet<string> = new Set<string>([
  // Mutates shared module-level LEGISLATION_COST_CLASS lookup map.
  "src/lib/budget/costs.test.ts",
  // Asserts exact key set of shared LEGISLATION_COST_CLASS lookup map.
  "src/lib/era/legislationCostCatalog.validation.test.ts",
  // Depends on empty module-level decision handler registry in decisionQueue.
  "src/lib/onePartyState/decisionQueue.test.ts",
  "src/lib/onePartyState/decisionEvents/registry.test.ts",
  // Asserts pruneProducerReceipts skips only on this turn's state, but reads the
  // shared deferredTurnWork queue another fast file can leave populated.
  "src/lib/retention/producerReceiptPrune.test.ts",
  // Asserts the starting queue length and drain order of the same shared queue.
  "src/lib/turn/deferredTurnWork.test.ts",
]);

const ISOLATED_MOCK_CALL_RE =
  /\bvi\.(?:mock|doMock|unmock|hoisted|resetModules|stubGlobal|stubEnv|useFakeTimers)\s*\(/;
const ISOLATED_GLOBAL_SPY_RE =
  /\bvi\.spyOn\s*\(\s*(?:process|global|globalThis|Date|Math|console)\b/;
const ISOLATED_DOM_ENV_RE = /@vitest-environment\s+(?:jsdom|happy-dom)/;
const ISOLATED_ENV_MUTATION_RE =
  /(?:delete\s+process\.env\b|process\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=)/;
const ISOLATED_GLOBAL_REGISTRY_RE =
  /\b(?:setStoredMarketizationLevel|hydrateStoredMarketizationLevels|registerDecisionHandler)\s*\(/;

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".cache"]);

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function walkFiles(dirAbs: string, out: string[] = []): string[] {
  if (!fs.existsSync(dirAbs)) return out;
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const childAbs = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      walkFiles(childAbs, out);
    } else if (entry.isFile()) {
      out.push(childAbs);
    }
  }
  return out;
}

export function discoverTestFiles(repoRoot: string): string[] {
  const discovered: string[] = [];

  for (const abs of walkFiles(path.join(repoRoot, "src"))) {
    const rel = toPosix(path.relative(repoRoot, abs));
    if (/\.(?:test\.tsx?|spec\.ts)$/.test(rel)) {
      discovered.push(rel);
    }
  }
  for (const abs of walkFiles(path.join(repoRoot, "tests"))) {
    const rel = toPosix(path.relative(repoRoot, abs));
    if (/\.test\.ts$/.test(rel)) {
      discovered.push(rel);
    }
  }
  for (const abs of walkFiles(path.join(repoRoot, "scripts"))) {
    const rel = toPosix(path.relative(repoRoot, abs));
    if (/\.test\.ts$/.test(rel)) {
      discovered.push(rel);
    }
  }

  return discovered.sort();
}

export function classifyTestFile(relPath: string, sourceText: string): "fast" | "isolated" {
  const rel = toPosix(relPath);
  if (
    rel.endsWith(".tsx") ||
    rel.endsWith(".integration.test.ts") ||
    /\.(?:mongo|realMongo)[^/]*\.test\.ts$/i.test(rel) ||
    rel.startsWith("scripts/architecture/") ||
    rel.startsWith("tests/") ||
    ISOLATED_ALLOWLIST.has(rel)
  ) {
    return "isolated";
  }

  if (
    ISOLATED_MOCK_CALL_RE.test(sourceText) ||
    ISOLATED_GLOBAL_SPY_RE.test(sourceText) ||
    ISOLATED_DOM_ENV_RE.test(sourceText) ||
    ISOLATED_ENV_MUTATION_RE.test(sourceText) ||
    ISOLATED_GLOBAL_REGISTRY_RE.test(sourceText)
  ) {
    return "isolated";
  }

  return "fast";
}

export interface TestIsolationPartition {
  all: string[];
  fast: string[];
  isolated: string[];
}

export function partitionTestFiles(repoRoot: string): TestIsolationPartition {
  const all = discoverTestFiles(repoRoot);
  const fast: string[] = [];
  const isolated: string[] = [];

  for (const rel of all) {
    const sourceText = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    if (classifyTestFile(rel, sourceText) === "isolated") {
      isolated.push(rel);
    } else {
      fast.push(rel);
    }
  }

  return { all, fast, isolated };
}

function escapeGlobLiteral(filePath: string): string {
  return filePath.replace(/([[\]{}()*?!\\,])/g, "\\$1");
}

/**
 * Pack concrete file paths into bounded brace-glob patterns so tinyglobby and
 * picomatch match the exact partition without per-file tree walks or hitting
 * picomatch's 65KB input limit. Catch-all route paths containing `..` stay
 * standalone because picomatch parses `..` inside `{...}` as a range.
 */
export function buildGlobPatterns(files: readonly string[], maxLen = 40_000): string[] {
  const byTopDir = new Map<string, string[]>();
  const standalone: string[] = [];

  for (const file of files) {
    if (file.includes("..")) {
      standalone.push(escapeGlobLiteral(file));
      continue;
    }
    const slashIdx = file.indexOf("/");
    const topDir = slashIdx === -1 ? "" : file.slice(0, slashIdx);
    const rest = slashIdx === -1 ? file : file.slice(slashIdx + 1);
    let list = byTopDir.get(topDir);
    if (!list) {
      list = [];
      byTopDir.set(topDir, list);
    }
    list.push(escapeGlobLiteral(rest));
  }

  const patterns = [...standalone];
  for (const [topDir, rests] of byTopDir.entries()) {
    const prefix = topDir ? `${topDir}/` : "";
    let batch: string[] = [];
    let batchLen = prefix.length + 2;

    const flush = () => {
      if (batch.length === 1) {
        patterns.push(`${prefix}${batch[0]}`);
      } else if (batch.length > 1) {
        patterns.push(`${prefix}{${batch.join(",")}}`);
      }
      batch = [];
      batchLen = prefix.length + 2;
    };

    for (const rest of rests) {
      if (batch.length > 0 && batchLen + rest.length + 1 > maxLen) {
        flush();
      }
      batch.push(rest);
      batchLen += rest.length + 1;
    }
    flush();
  }

  return patterns;
}
