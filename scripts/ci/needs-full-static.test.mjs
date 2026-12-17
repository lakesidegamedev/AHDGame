import test from "node:test";
import assert from "node:assert/strict";
import { isVersionOnlyManifestChange, needsFullStaticCheck } from "./needs-full-static.mjs";

const PKG_BEFORE = JSON.stringify({
  name: "a-house-divided",
  version: "1.21.0",
  scripts: { lint: "eslint" },
  dependencies: { next: "16.4.6" },
});

const PKG_VERSION_BUMP = JSON.stringify({
  name: "a-house-divided",
  version: "1.22.0",
  scripts: { lint: "eslint" },
  dependencies: { next: "16.4.6" },
});

const PKG_DEP_BUMP = JSON.stringify({
  name: "a-house-divided",
  version: "1.22.0",
  scripts: { lint: "eslint" },
  dependencies: { next: "16.5.0" },
});

const LOCK_BEFORE = JSON.stringify({
  name: "a-house-divided",
  version: "1.21.0",
  lockfileVersion: 3,
  packages: {
    "": { name: "a-house-divided", version: "1.21.0", dependencies: { next: "16.4.6" } },
  },
});

const LOCK_VERSION_BUMP = JSON.stringify({
  name: "a-house-divided",
  version: "1.22.0",
  lockfileVersion: 3,
  packages: {
    "": { name: "a-house-divided", version: "1.22.0", dependencies: { next: "16.4.6" } },
  },
});

const LOCK_DEP_BUMP = JSON.stringify({
  name: "a-house-divided",
  version: "1.22.0",
  lockfileVersion: 3,
  packages: {
    "": { name: "a-house-divided", version: "1.22.0", dependencies: { next: "16.5.0" } },
  },
});

test("skips full lint and format checks when package manifests only bump version", () => {
  const pairs = {
    "package.json": { before: PKG_BEFORE, after: PKG_VERSION_BUMP },
    "package-lock.json": { before: LOCK_BEFORE, after: LOCK_VERSION_BUMP },
  };
  const files = ["package.json", "package-lock.json", "content/changelog/public/1.22.0.md"];
  assert.equal(
    needsFullStaticCheck("lint", files, (p) => pairs[p]),
    false
  );
  assert.equal(
    needsFullStaticCheck("format", files, (p) => pairs[p]),
    false
  );
});

test("requires full lint and format checks when dependencies or configs change", () => {
  const depPairs = {
    "package.json": { before: PKG_BEFORE, after: PKG_DEP_BUMP },
    "package-lock.json": { before: LOCK_BEFORE, after: LOCK_DEP_BUMP },
  };
  assert.equal(
    needsFullStaticCheck("lint", ["package.json", "package-lock.json"], (p) => depPairs[p]),
    true
  );
  assert.equal(
    needsFullStaticCheck("lint", ["eslint.config.mjs", "src/a.ts"], () => null),
    true
  );
  assert.equal(
    needsFullStaticCheck("lint", ["tsconfig.build.json"], () => null),
    true
  );
  assert.equal(
    needsFullStaticCheck("format", [".prettierignore"], () => null),
    true
  );
});

test("fails safe to full check when revision manifest data is missing or malformed", () => {
  assert.equal(
    needsFullStaticCheck("lint", ["package.json"], () => null),
    true
  );
  assert.equal(isVersionOnlyManifestChange("package.json", "{", PKG_VERSION_BUMP), false);
});
