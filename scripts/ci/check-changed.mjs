#!/usr/bin/env node
// The checks worth running before every push: every architecture rule, then types, lint and formatting for the files this
// branch changed and the files that import them. The whole project, the tests and the build are left to CI.
//
//   npm run check:changed                 what differs from development, uncommitted work included
//   npm run check:changed -- a.ts b.tsx   only these files
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveTypecheckEngine } from "./typecheck.mjs";

const SCRIPT_ENDINGS = [".ts", ".tsx", ".mts", ".cts"];
const LINT_ENDINGS = [...SCRIPT_ENDINGS, ".js", ".jsx", ".mjs", ".cjs"];
const RULES = "scripts/architecture";
const WIDE_CHANGE = 300; // Past this a type check of the parts is no cheaper than CI's check of everything.
const WIDE_USE = 400;
const AT_ONCE = 3;

const endsWithAny = (file, endings) => endings.some((ending) => file.endsWith(ending));

/** What an import of this file ends with: its name, or its folder's name for an index file. */
export function importedAs(file) {
  const ending = [".d.ts", ...LINT_ENDINGS].find((one) => file.endsWith(one)) ?? "";
  const bare = file.slice(0, file.length - ending.length);
  const name = path.posix.basename(bare);
  return name === "index" ? path.posix.basename(path.posix.dirname(bare)) : name;
}

/** Whether an import written in `from` can mean one of the changed files. */
export function pointsAt(specifier, from, changed) {
  let target;
  if (specifier.startsWith("@/")) target = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith("@shared/")) target = `src/shared/${specifier.slice(8)}`;
  else if (specifier.startsWith(".")) target = path.posix.join(path.posix.dirname(from), specifier);
  else return false;
  return changed.some(
    (file) =>
      file === target ||
      LINT_ENDINGS.some(
        (end) =>
          file === target + end ||
          file === `${target}/index${end}` ||
          (target.endsWith(".js") && file === target.slice(0, -3) + end)
      )
  );
}

/** The quoted words in a file that could be import paths. */
export function quoted(text) {
  const found = [];
  for (const mark of ['"', "'"]) {
    for (const line of text.split("\n")) {
      const parts = line.split(mark);
      for (let at = 1; at < parts.length; at += 2) found.push(parts[at]);
    }
  }
  return found;
}

function git(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    return [];
  }
}

function changedFiles(root) {
  for (const upstream of ["origin/development", "@{upstream}"]) {
    const base = git(root, ["merge-base", "HEAD", upstream])[0]?.trim();
    if (base) {
      return [
        ...new Set([
          ...git(root, ["diff", "-z", "--name-only", "--no-renames", base]),
          ...git(root, ["ls-files", "-z", "--others", "--exclude-standard"]),
        ]),
      ];
    }
  }
  throw new Error(
    "Cannot tell what changed here. Run git fetch origin development, or name the files."
  );
}

function importers(root, changed) {
  const names = [
    ...new Set(changed.filter((file) => endsWithAny(file, LINT_ENDINGS)).map(importedAs)),
  ];
  if (names.length === 0) return [];
  const patterns = names
    .flatMap((name) => [`/${name}"`, `/${name}'`, `/${name}.js"`])
    .flatMap((text) => ["-e", text]);
  return git(root, [
    "grep",
    "-z",
    "-l",
    "-F",
    "--untracked",
    ...patterns,
    "--",
    "*.ts",
    "*.tsx",
    "*.mts",
  ]).filter(
    (file) =>
      !changed.includes(file) &&
      quoted(fs.readFileSync(path.join(root, file), "utf8")).some((word) =>
        pointsAt(word, file, changed)
      )
  );
}

/** A tsconfig for these files alone, with the declarations the whole project shares. */
function typeProject(root, files) {
  const folder = path.join(root, ".cache/check-changed");
  fs.mkdirSync(folder, { recursive: true });
  const next = path.join(folder, "next.d.ts");
  fs.writeFileSync(
    next,
    '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n'
  );
  const shared = [
    ...git(root, ["ls-files", "-z", "*.d.ts"]),
    ...git(root, ["grep", "-z", "-l", "-F", "declare global", "--", "*.ts", "*.tsx"]),
  ];
  const left = JSON.parse(fs.readFileSync(path.join(root, "tsconfig.json"), "utf8")).exclude;
  const typed = [...new Set([...files, ...shared])].filter(
    (file) =>
      !left.some((one) => file === one || file.startsWith(`${one}/`)) &&
      fs.existsSync(path.join(root, file))
  );
  const project = path.join(folder, "tsconfig.json");
  const options = {
    incremental: false,
    noEmit: true,
    paths: { "@/*": [`${root}/src/*`], "@shared/*": [`${root}/src/shared/*`] },
  };
  fs.writeFileSync(
    project,
    JSON.stringify({
      extends: path.join(root, "tsconfig.json"),
      compilerOptions: options,
      include: [],
      exclude: [],
      files: [next, ...typed.map((file) => path.join(root, file))],
    })
  );
  return project;
}

function run(root, { name, command, args, fix }) {
  const began = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: { GOMAXPROCS: "3", ...process.env },
    });
    let said = "";
    child.stdout.on("data", (data) => (said += data));
    child.stderr.on("data", (data) => (said += data));
    child.on("error", (error) =>
      resolve({ name, fix, ok: false, said: String(error), seconds: 0 })
    );
    child.on("close", (code) =>
      resolve({ name, fix, ok: code === 0, said, seconds: Math.round((Date.now() - began) / 1000) })
    );
  });
}

export function planned(root, changed, { engine = resolveTypecheckEngine() } = {}) {
  const node = process.execPath;
  const tool = (file, ...args) => ({
    command: node,
    args: [path.join(root, "node_modules", file), ...args],
  });
  const ratchets = fs
    .readdirSync(path.join(root, RULES))
    .filter((file) => file.endsWith("Ratchet.cli.ts"))
    .map((file) => ({
      name: `rule: ${file.slice(0, -"Ratchet.cli.ts".length)}`,
      ...tool("tsx/dist/cli.mjs", path.join(RULES, file), "check"),
    }));
  const jobs = [
    { name: "architecture audit", command: node, args: ["scripts/architecture-audit.mjs"] },
    ...ratchets,
  ];
  jobs.push({
    name: "changelog entries",
    ...tool("tsx/dist/cli.mjs", "scripts/changelog/check-entries.ts"),
  });
  const present = changed.filter((file) => fs.existsSync(path.join(root, file)));
  const notes = [];
  if (changed.length > WIDE_CHANGE) {
    notes.push(
      `${changed.length} files changed. Types, lint and formatting of a change this wide are left to CI.`
    );
    return { jobs, notes };
  }
  if (present.length > 0) {
    jobs.push({
      name: "formatting",
      fix: "npx prettier --write <files>",
      ...tool(
        "prettier/bin/prettier.cjs",
        "--check",
        "--ignore-unknown",
        "--log-level",
        "warn",
        "--",
        ...present
      ),
    });
  }
  const linted = present.filter((file) => endsWithAny(file, LINT_ENDINGS));
  if (linted.length > 0)
    jobs.push({
      name: "lint",
      ...tool("eslint/bin/eslint.js", "--no-warn-ignored", "--", ...linted),
    });
  let typed = changed.some((file) => endsWithAny(file, SCRIPT_ENDINGS))
    ? present.filter((file) => endsWithAny(file, SCRIPT_ENDINGS))
    : [];
  const using = importers(root, changed);
  if (using.length > WIDE_USE)
    notes.push(`${using.length} files use what you changed. CI checks the types of those.`);
  else typed = [...typed, ...using.filter((file) => endsWithAny(file, SCRIPT_ENDINGS))];
  if (typed.length > 0) {
    const bin = engine === "tsgo" ? "@typescript/native-preview/bin/tsgo" : "typescript/bin/tsc";
    // First in line: it takes the longest.
    jobs.unshift({
      name: `types (${typed.length} files and what they import)`,
      ...tool(bin, "-p", typeProject(root, typed), "--pretty", "false"),
    });
  }
  return { jobs, notes };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const named = process.argv
    .slice(2)
    .map((file) => path.relative(root, path.resolve(file)).split(path.sep).join("/"));
  const changed = named.length > 0 ? named : changedFiles(root);
  const { jobs, notes } = planned(root, changed);
  console.log(`Checking ${changed.length} changed files`);
  for (const note of notes) console.log(note);
  const failed = [];
  const lane = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const done = await run(root, job);
      console.log(`${done.ok ? "ok    " : "FAILED"} ${done.name} (${done.seconds}s)`);
      if (!done.ok) failed.push(done);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
  for (const one of failed) {
    console.log(`\n${one.name}\n${one.said.trim().slice(-6000)}`);
    if (one.fix) console.log(`Fix: ${one.fix}`);
  }
  if (failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
