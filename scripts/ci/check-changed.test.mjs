import assert from "node:assert/strict";
import { test } from "node:test";
import { importedAs, pointsAt, quoted } from "./check-changed.mjs";

test("a file is imported by its name and an index by its folder", () => {
  assert.equal(importedAs("src/lib/turn/clock.ts"), "clock");
  assert.equal(importedAs("src/lib/turn/index.ts"), "turn");
  assert.equal(importedAs("src/types/global.d.ts"), "global");
});

test("aliases, relative paths and index files lead to the changed file", () => {
  const changed = ["src/lib/turn/clock.ts", "src/shared/money/index.ts"];
  assert.ok(pointsAt("@/lib/turn/clock", "src/app/page.tsx", changed));
  assert.ok(pointsAt("./clock", "src/lib/turn/run.ts", changed));
  assert.ok(pointsAt("../turn/clock.js", "src/lib/npp/run.ts", changed));
  assert.ok(pointsAt("@shared/money", "src/app/page.tsx", changed));
});

test("another file of the same name does not count", () => {
  const changed = ["src/lib/turn/clock.ts"];
  assert.ok(!pointsAt("./clock", "src/lib/npp/run.ts", changed));
  assert.ok(!pointsAt("clock", "src/lib/turn/run.ts", changed));
});

test("import paths are found in either kind of quotes", () => {
  const words = quoted("import { a } from \"./a\";\nconst b = await import('@/lib/b');");
  assert.ok(words.includes("./a") && words.includes("@/lib/b"));
});
