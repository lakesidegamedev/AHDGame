/**
 * Keeps the checks that judge a country or an era apart from the data they judge.
 *
 * Fails when one pull request edits a readiness check together with country
 * data, or records fewer finished countries than the base branch does.
 *
 * Usage: node scripts/ci/readiness-check-guard.mjs <base-ref>
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const REPORT = "src/lib/world/eraStartReport.json";

const CHECK_FILES = [
  "src/lib/world/countryReadinessContract.ts",
  "src/lib/world/eraReadiness.ts",
  "src/lib/admin/resetRehearsal/referenceFigures.ts",
  "src/lib/admin/resetRehearsal/rules.ts",
  "src/lib/test-utils/__fixtures__/countryStartRows.ts",
  "src/lib/test-utils/__fixtures__/presetBootstrapChecks.ts",
  "scripts/ci/readiness-check-guard.mjs",
];
const CHECK_FOLDERS = ["src/lib/seeds/contract/"];
const DATA_FOLDERS = ["src/lib/countries/", "src/lib/seeds/"];

const isTest = (path) => path.includes(".test.") || path.includes("/__snapshots__/");
export const isCheck = (path) =>
  !isTest(path) &&
  (CHECK_FILES.includes(path) || CHECK_FOLDERS.some((folder) => path.startsWith(folder)));
export const isCountryData = (path) =>
  !isTest(path) && !isCheck(path) && DATA_FOLDERS.some((folder) => path.startsWith(folder));

/** Entries the head report records as worse than the base report. */
export function reportRegressions(base, head) {
  const worse = [];
  for (const [era, before] of Object.entries(base)) {
    const after = head[era];
    if (!after) {
      worse.push(`${era} was removed`);
      continue;
    }
    if (before.starts && !after.starts) worse.push(`${era} no longer starts`);
    for (const [country, was] of Object.entries(before.countries)) {
      const now = after.countries[country];
      if (!now) {
        if (after.starts) worse.push(`${era} ${country} was removed`);
        continue;
      }
      const lost = now.missing.filter((part) => !was.missing.includes(part));
      if (lost.length > 0) worse.push(`${era} ${country} lost ${lost.join(", ")}`);
    }
  }
  return worse;
}

export function guardProblems(changed, baseReport, headReport) {
  const problems = [];
  const checks = changed.filter(isCheck);
  const data = changed.filter(isCountryData);
  if (checks.length > 0 && data.length > 0) {
    problems.push(
      `This change edits a readiness check and country data together. Move the check into its own pull request.\n` +
        `  Checks: ${checks.join(", ")}\n  Country data: ${data.slice(0, 5).join(", ")}${data.length > 5 ? ` and ${data.length - 5} more` : ""}`
    );
  }
  if (baseReport) {
    const worse = reportRegressions(baseReport, headReport);
    if (worse.length > 0) {
      problems.push(`${REPORT} records less than the base branch does: ${worse.join("; ")}`);
    }
  }
  return problems;
}

function main() {
  const base = process.argv[2];
  if (!base) throw new Error("Pass the base ref");
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const changed = git("diff", "--name-only", "-z", base, "HEAD").split("\0").filter(Boolean);
  const existed = git("ls-tree", "--name-only", base, "--", REPORT).trim() !== "";
  const problems = guardProblems(
    changed,
    existed ? JSON.parse(git("show", `${base}:${REPORT}`)) : null,
    JSON.parse(readFileSync(REPORT, "utf8"))
  );
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("Readiness checks and country data are separate.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
