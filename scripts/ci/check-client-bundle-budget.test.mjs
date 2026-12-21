import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  findBudgetViolations,
  inspectClientChunks,
  MAX_CHUNK_BYTES,
  MAX_TOTAL_BYTES,
} from "./check-client-bundle-budget.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "client-bundle-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function chunk(root, name, bytes) {
  const path = join(root, name);
  writeFileSync(path, "");
  truncateSync(path, bytes);
}

test("counts only top-level JavaScript files and ranks the largest first", (t) => {
  const root = fixture(t);
  chunk(root, "small.js", 7);
  chunk(root, "second.js", MAX_CHUNK_BYTES);
  chunk(root, "first.js", MAX_CHUNK_BYTES);
  chunk(root, "small.js.map", MAX_CHUNK_BYTES + 1);
  chunk(root, "styles.css", MAX_CHUNK_BYTES + 1);
  mkdirSync(join(root, "nested.js"));
  chunk(join(root, "nested.js"), "nested.js", MAX_CHUNK_BYTES + 1);
  const result = inspectClientChunks(root);
  assert.deepEqual(result, {
    chunks: [
      { name: "first.js", bytes: MAX_CHUNK_BYTES },
      { name: "second.js", bytes: MAX_CHUNK_BYTES },
      { name: "small.js", bytes: 7 },
    ],
    totalBytes: 2 * MAX_CHUNK_BYTES + 7,
  });
  assert.deepEqual(findBudgetViolations(result), []);
});

test("enforces individual and total limits independently", (t) => {
  const root = fixture(t);
  chunk(root, "entry.js", MAX_CHUNK_BYTES + 1);
  assert.match(
    findBudgetViolations(inspectClientChunks(root)).join("\n"),
    /entry\.js.*per-chunk limit/
  );
  const fullChunks = Math.floor(MAX_TOTAL_BYTES / MAX_CHUNK_BYTES) - 1;
  for (let i = 0; i < fullChunks; i++) chunk(root, `shared-${i}.js`, MAX_CHUNK_BYTES);
  chunk(root, "entry.js", MAX_TOTAL_BYTES - fullChunks * MAX_CHUNK_BYTES);
  assert.deepEqual(findBudgetViolations(inspectClientChunks(root)), []);
  chunk(root, "extra.js", 1);
  const violations = findBudgetViolations(inspectClientChunks(root));
  assert.equal(violations.length, 1);
  assert.match(violations[0], /total limit is 25 MiB/);
});

test("fails when the build supplies no client chunks", (t) => {
  const root = fixture(t);
  assert.throws(() => inspectClientChunks(root), /No client JavaScript chunks/);
  assert.throws(() => inspectClientChunks(join(root, "missing")), { code: "ENOENT" });
});
