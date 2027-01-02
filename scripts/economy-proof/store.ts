/** Files a proof keeps between runs: checkouts, finished arms, reports. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const REPOSITORY = path.resolve(__dirname, "../..");
export const HOME =
  process.env.ECONOMY_PROOF_HOME || path.join(homedir(), ".cache", "ahd-economy-proof");
export const PROOF_MONGO_URI =
  process.env.PROOF_MONGO_URI ||
  "mongodb://127.0.0.1:27118/?directConnection=true&w=1&journal=false";

/**
 * How to run a branch's code. ECONOMY_PROOF_SANDBOX may name a program that shuts the command
 * after it in a box. A shared server needs one, because anybody's branch can be tested there.
 */
export function engineCommand(...args: string[]): [string, string[]] {
  const sandbox = process.env.ECONOMY_PROOF_SANDBOX;
  return sandbox ? [sandbox, [process.execPath, ...args]] : [process.execPath, args];
}

export const folder = (...parts: string[]) => {
  const full = path.join(HOME, ...parts);
  mkdirSync(full, { recursive: true });
  return full;
};

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: REPOSITORY, encoding: "utf8" }).trim();

/**
 * A # and a number name a pull request. Its code will run on this machine, so only pull
 * requests from this repository's own branches are fetched, never a fork's.
 */
function fetchPullRequest(number: string): string {
  const found = execFileSync(
    "gh",
    ["pr", "view", number, "--json", "isCrossRepository,headRefOid"],
    { cwd: REPOSITORY, encoding: "utf8", timeout: 30_000 }
  );
  const { isCrossRepository, headRefOid } = JSON.parse(found) as {
    isCrossRepository: boolean;
    headRefOid: string;
  };
  if (isCrossRepository !== false)
    throw new Error(`Pull request #${number} comes from a fork, so its code is not run here`);
  git("fetch", "--quiet", "origin", `pull/${number}/head`);
  return headRefOid;
}

export function resolveCommit(ref: string): string {
  const number = ref.startsWith("#") ? Number(ref.slice(1)) : NaN;
  const target = Number.isInteger(number) && number > 0 ? fetchPullRequest(String(number)) : ref;
  return git("rev-parse", "--verify", "--end-of-options", `${target}^{commit}`);
}

/** The code a change was made on: where its branch left development, or one step back once merged. */
export function beforeChange(commit: string): string {
  const fork = git("merge-base", "--end-of-options", "origin/development", commit);
  return fork === commit ? git("rev-parse", "--verify", "--end-of-options", `${commit}^1`) : fork;
}

const SEED_CODE = ["seeds", "admin", "constants", "extraction", "world", "countries"];

/** Identity of the code that decides a fresh world's opening, so a seed change rebuilds it. */
export function seedKey(commit: string): string {
  const trees = SEED_CODE.map((name) => git("rev-parse", `${commit}:src/lib/${name}`));
  return createHash("sha256").update(trees.join()).digest("hex").slice(0, 18);
}

/** Changes whenever the way a run is driven or measured does, so old runs are not reused. */
export function methodKey(): string {
  const hash = createHash("sha256");
  for (const file of ["worker.ts", "readings.ts", "worlds.ts", "rules/readingRules.ts"])
    hash.update(readFileSync(path.join(__dirname, file)));
  return hash.digest("hex").slice(0, 16);
}

/** Identity of the code that saves and reads a market turn, so an old copy is never misread. */
export function quickKey(): string {
  const hash = createHash("sha256");
  for (const file of [
    "worker.ts",
    "marketTurn.ts",
    "marketSolve.ts",
    "marketFaults.ts",
    "limits.ts",
    "rules/ceilingRules.ts",
    "rules/limitReportRules.ts",
    "rules/marketChangeRules.ts",
    "rules/marketSummaryRules.ts",
  ])
    hash.update(readFileSync(path.join(__dirname, file)));
  return hash.digest("hex").slice(0, 16);
}

/** A clean copy of one commit, so uncommitted edits can never leak into a proof. */
export function checkout(commit: string): string {
  const target = path.join(folder("source"), commit);
  if (existsSync(target)) return target;
  const building = `${target}.${process.pid}`;
  mkdirSync(building, { recursive: true });
  const archive = `${building}.tar`;
  git("archive", "--format=tar", `--output=${archive}`, commit, "--", ".", ":!public", ":!docs");
  execFileSync("tar", ["-xf", archive, "-C", building]);
  execFileSync("rm", ["-f", archive]);
  symlinkSync(path.join(REPOSITORY, "node_modules"), path.join(building, "node_modules"));
  renameSync(building, target);
  return target;
}

/** Just the game's code at one commit, for testing a rule without a world. */
export function checkoutCode(commit: string): string {
  const target = path.join(folder("code"), commit);
  if (existsSync(target)) return target;
  const building = `${target}.${process.pid}`;
  mkdirSync(building, { recursive: true });
  const archive = `${building}.tar`;
  git("archive", "--format=tar", `--output=${archive}`, commit, "--", "src/lib", "tsconfig.json");
  execFileSync("tar", ["-xf", archive, "-C", building]);
  execFileSync("rm", ["-f", archive]);
  symlinkSync(path.join(REPOSITORY, "node_modules"), path.join(building, "node_modules"));
  if (existsSync(target)) execFileSync("rm", ["-rf", building]);
  else renameSync(building, target);
  return target;
}

export function readJson<T>(file: string): T | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
}

/** Written whole or not at all, so a reader never sees half a result. */
export function writeJson(file: string, value: unknown) {
  const partial = `${file}.${process.pid}.partial`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, file);
}
