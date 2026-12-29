import assert from "node:assert/strict";
import test from "node:test";
import { guardProblems, reportRegressions } from "./readiness-check-guard.mjs";

const CHECK = "src/lib/world/countryReadinessContract.ts";
const DATA = "src/lib/countries/in/data/inRegions1979.ts";
const report = (missing, starts = true) => ({
  "1979-default": { starts, countries: { IN: { missing } } },
});

test("a check edited together with country data is stopped", () => {
  const [problem] = guardProblems([CHECK, DATA], null, {});
  assert.ok(problem.includes(CHECK));
  assert.ok(problem.includes(DATA));
});

test("either one alone passes, and tests may travel with data", () => {
  assert.deepEqual(guardProblems([CHECK], null, {}), []);
  assert.deepEqual(
    guardProblems([DATA, "src/lib/seeds/contract/seedContract.test.ts"], null, {}),
    []
  );
});

test("the report can improve but never get worse", () => {
  assert.deepEqual(reportRegressions(report(["budget"]), report([])), []);
  assert.deepEqual(reportRegressions(report([]), report(["budget"])), [
    "1979-default IN lost budget",
  ]);
  assert.deepEqual(reportRegressions(report([]), report([], false)), [
    "1979-default no longer starts",
  ]);
  assert.deepEqual(reportRegressions(report([]), {}), ["1979-default was removed"]);
});
