import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const LINT_STATIC_PATHS = new Set([".eslintignore", ".eslintrc"]);
const FORMAT_STATIC_PATHS = new Set([".editorconfig", ".prettierignore", ".prettierrc"]);

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function stripVersionOnlyFields(filePath, rawJson) {
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parsed;
  if (filePath === "package.json") {
    delete parsed.version;
    return parsed;
  }
  if (filePath === "package-lock.json") {
    delete parsed.version;
    if (
      parsed.packages &&
      typeof parsed.packages === "object" &&
      !Array.isArray(parsed.packages) &&
      Object.prototype.hasOwnProperty.call(parsed.packages, "")
    ) {
      const rootPkg = parsed.packages[""];
      if (rootPkg && typeof rootPkg === "object" && !Array.isArray(rootPkg)) {
        delete rootPkg.version;
      }
    }
    return parsed;
  }
  return parsed;
}

/** True when a JSON manifest only changed top-level package version metadata. */
export function isVersionOnlyManifestChange(filePath, beforeRaw, afterRaw) {
  if (typeof beforeRaw !== "string" || typeof afterRaw !== "string") return false;
  try {
    const before = JSON.stringify(canonicalize(stripVersionOnlyFields(filePath, beforeRaw)));
    const after = JSON.stringify(canonicalize(stripVersionOnlyFields(filePath, afterRaw)));
    return before === after;
  } catch {
    return false;
  }
}

export function matchesLintConfig(filePath) {
  return (
    LINT_STATIC_PATHS.has(filePath) ||
    filePath.startsWith(".eslintrc.") ||
    filePath.startsWith("eslint.config.") ||
    filePath.startsWith("eslint-rules/") ||
    (filePath.startsWith("tsconfig") && filePath.endsWith(".json"))
  );
}

export function matchesFormatConfig(filePath) {
  return (
    FORMAT_STATIC_PATHS.has(filePath) ||
    filePath.startsWith(".prettierrc.") ||
    filePath.startsWith("prettier.config.")
  );
}

/**
 * Determine whether CI needs a repository-wide lint or Prettier pass instead of
 * checking only changed files. Fails safe (returns true) on unreadable or
 * non-version manifest edits.
 */
export function needsFullStaticCheck(mode, changedFiles, readRevisionPair) {
  for (const filePath of changedFiles) {
    if (!filePath) continue;
    if (mode === "lint" && matchesLintConfig(filePath)) return true;
    if (mode === "format" && matchesFormatConfig(filePath)) return true;
    if (filePath === "package.json" || filePath === "package-lock.json") {
      const pair = readRevisionPair(filePath);
      if (!pair || !isVersionOnlyManifestChange(filePath, pair.before, pair.after)) {
        return true;
      }
    }
  }
  return false;
}

function readGitFilePair(filePath, baseRef = "HEAD^1", headRef = "HEAD") {
  try {
    const before = execFileSync("git", ["show", `${baseRef}:${filePath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const after = execFileSync("git", ["show", `${headRef}:${filePath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { before, after };
  } catch {
    return null;
  }
}

function main() {
  const mode = process.argv[2];
  if (mode !== "lint" && mode !== "format") {
    process.stdout.write("true\n");
    process.exitCode = 1;
    return;
  }
  const raw = readFileSync(0, "utf8");
  const changedFiles = raw.split("\0").filter(Boolean);
  const full = needsFullStaticCheck(mode, changedFiles, (filePath) => readGitFilePair(filePath));
  process.stdout.write(full ? "true\n" : "false\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
