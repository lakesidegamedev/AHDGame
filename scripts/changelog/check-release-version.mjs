import { execFileSync } from "node:child_process";
import { nextStableVersion, RELEASE_BUMPS } from "./stable-version.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const readJson = (ref, file) => JSON.parse(git("show", `${ref}:${file}`));

function check(base, head) {
  const { version: previous } = readJson(base, "package.json");
  const { version } = readJson(head, "package.json");
  const lock = readJson(head, "package-lock.json");
  if (lock.version !== version || lock.packages?.[""]?.version !== version) {
    throw new Error("The game version in package.json and both root lockfile fields must match.");
  }
  if (version === previous) return;

  const prefix = (process.env.RELEASE_PR_TITLE ?? "").split(":")[0].trim();
  if (!prefix.replace("!", "").endsWith("(release)")) {
    throw new Error(
      "The game version can only change in a release PR with a (release) title scope."
    );
  }
  const allowed = RELEASE_BUMPS.map((bump) => nextStableVersion(previous, bump));
  if (!allowed.includes(version)) {
    throw new Error(
      `Choose the next patch, minor, or major after ${previous}: ${allowed.join(", ")}.`
    );
  }

  for (const audience of ["public", "dev"]) {
    const note = `content/changelog/${audience}/${version}.md`;
    const added = git(
      "diff",
      "--no-renames",
      "--name-only",
      "--diff-filter=A",
      base,
      head,
      "--",
      note
    );
    if (!added.trim()) throw new Error(`The release PR must add ${note}.`);
  }
  console.log(
    `Validated ${RELEASE_BUMPS[allowed.indexOf(version)]} release ${previous} → ${version}.`
  );
}

try {
  check(process.argv[2] ?? "HEAD^1", process.argv[3] ?? "HEAD");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
