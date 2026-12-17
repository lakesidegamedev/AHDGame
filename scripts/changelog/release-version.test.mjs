import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { nextStableVersion } from "./stable-version.mjs";

test("stable release bumps move one component and reset lower components", () => {
  assert.equal(nextStableVersion("1.21.7", "patch"), "1.21.8");
  assert.equal(nextStableVersion("1.21.7", "minor"), "1.22.0");
  assert.equal(nextStableVersion("1.21.7", "major"), "2.0.0");
  assert.throws(() => nextStableVersion("1.21.0-rc.1", "minor"));
  assert.throws(() => nextStableVersion("1.21.0", "hotfix"));
});

test("only a release PR with the next version and both notes can change the game version", (t) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "ahd-release-version-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const check = (title, base, head) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./check-release-version.mjs", import.meta.url)), base, head],
      { cwd, env: { ...process.env, RELEASE_PR_TITLE: title }, encoding: "utf8" }
    );
  const manifest = (version, rootLock = version) => {
    writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ version }));
    writeFileSync(
      path.join(cwd, "package-lock.json"),
      JSON.stringify({
        version,
        packages: { "": { version: rootLock } },
      })
    );
  };
  const commit = (title) => {
    git("add", "--all");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", title);
    return git("rev-parse", "HEAD").trim();
  };
  const note = (audience, version) => {
    const dir = path.join(cwd, "content", "changelog", audience);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${version}.md`), "Release notes\n");
  };

  git("init", "-q");
  manifest("1.21.0");
  const base = commit("Base");
  assert.equal(check("docs: update guide", base, base).status, 0);

  manifest("1.22.0", "1.21.0");
  assert(
    check("chore(release): 1.22.0", base, commit("Mismatched lock")).stderr.includes("lockfile")
  );
  manifest("1.22.0");
  note("public", "1.22.0");
  const missingNotes = commit("One changelog");
  assert(check("feat: unrelated change", base, missingNotes).stderr.includes("title scope"));
  assert(check("chore(release): 1.22.0", base, missingNotes).stderr.includes("dev/1.22.0.md"));
  note("dev", "1.22.0");
  assert.equal(check("chore(release): 1.22.0", base, commit("Complete release")).status, 0);

  manifest("1.23.0");
  assert(
    check("chore(release): 1.23.0", base, commit("Skipped version")).stderr.includes("next patch")
  );
});
