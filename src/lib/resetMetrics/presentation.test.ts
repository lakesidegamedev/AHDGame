import { describe, expect, it } from "vitest";
import { primaryMetrics } from "./catalog";
import {
  metricAggregationLabel,
  metricDataBasis,
  metricDisplayUnit,
  metricDomainId,
  metricFreshnessLabel,
  metricHasPolicyPressure,
  metricOwnerLabel,
  metricQualityExplanation,
  metricQualityLabel,
  metricRefreshLabel,
  metricWorldImpactSummary,
  playerMetricDescription,
  playerMetricDescriptionIds,
} from "./presentation";
import type { ObservationStatus } from "./rules/openingObservation";

const BANNED_JARGON =
  /Reference-complete|equivalised|Legacy calculations|cohort engine|game-calibrated|owned observation|owned data|data note identifies/i;
const DASHES = /[—–]/;

describe("reset metric player presentation", () => {
  it("distinguishes publication freshness from board age and unknown legacy timestamps", () => {
    expect(metricFreshnessLabel(311)).toBe("Last updated: turn 311");
    expect(metricFreshnessLabel(289, true)).toBe("Oldest regional update: turn 289");
    expect(metricFreshnessLabel(undefined)).toBe("Last updated: not recorded");
    expect(metricFreshnessLabel(48, true, "election")).toBe("From the election on turn 48");
  });

  it("authors plain-English drilldown copy and world impact summaries for every primary metric", () => {
    expect(new Set(playerMetricDescriptionIds)).toEqual(
      new Set(primaryMetrics.map((row) => row.id))
    );
    for (const metric of primaryMetrics) {
      const description = playerMetricDescription(metric);
      expect(description.length).toBeGreaterThan(20);
      expect(description.length, `verbose description on ${metric.id}`).toBeLessThanOrEqual(95);
      expect(description).not.toMatch(/[a-z][A-Z]/);
      expect(description).not.toMatch(BANNED_JARGON);
      expect(description).not.toMatch(DASHES);

      const impact = metricWorldImpactSummary(metric.id);
      expect(impact).toBeTruthy();
      expect(impact!.length, `verbose impact on ${metric.id}`).toBeLessThanOrEqual(65);
      expect(impact!).not.toMatch(/^Affects\b/i);
      expect(impact!).not.toMatch(BANNED_JARGON);
      expect(impact!).not.toMatch(DASHES);
    }
    expect(metricWorldImpactSummary("999")).toBeNull();
  });

  it("translates internal measurement values into plain English without dashes or jargon", () => {
    const unemployment = primaryMetrics.find((metric) => metric.id === "01")!;
    expect(playerMetricDescription(unemployment)).not.toContain("laborParticipation");
    expect(metricOwnerLabel(unemployment.owner)).toBe("Labor market");
    expect(metricRefreshLabel(unemployment.refresh)).toBe("Every turn");
    expect(metricAggregationLabel(unemployment.aggregation)).toContain(
      "underlying people or events"
    );

    const statuses: ObservationStatus[] = ["observed", "derived", "proxy", "unavailable"];
    for (const status of statuses) {
      for (const text of [
        metricDataBasis(status, false),
        metricDataBasis(status, true),
        metricQualityLabel(status),
        metricQualityExplanation(status),
      ]) {
        expect(text).not.toMatch(BANNED_JARGON);
        expect(text).not.toMatch(DASHES);
      }
    }
  });

  it("groups military readiness with energy security", () => {
    expect(metricDomainId({ id: "57", path: "governance.militaryReadiness" })).toBe("security");
    expect(metricDomainId({ id: "58", path: "security.energySecurity" })).toBe("security");
    expect(metricDomainId({ id: "48", path: "governance.corruptionIndex" })).toBe("governance");
  });
});

it("does not label a modeled index as days or an unrelated opening era", () => {
  expect(metricDisplayUnit("treatment-delay index, later median days")).toContain(
    "20 is the typical wait"
  );
  expect(metricDisplayUnit("treatment-delay index")).toContain("40 is twice as long");
  expect(metricDisplayUnit("1991 country housing-burden index")).toContain(
    "100 is the country's typical burden"
  );
  expect(metricDisplayUnit("1991 country housing-burden index")).not.toContain("days");
  expect(metricDisplayUnit("median days")).toBe("median days");
  expect(metricDisplayUnit("% disposable income spent on housing")).toBe(
    "% disposable income spent on housing"
  );
});

it("does not count inherited zero-net laws as active pressure", () => {
  expect(
    metricHasPolicyPressure({
      policyPressure: { combined: 0 },
      legislativeEffect: { favorableNormalizedPoints: 1.31 },
    })
  ).toBe(false);
  expect(metricHasPolicyPressure({ policyPressure: { combined: -0.2 } })).toBe(true);
  expect(
    metricHasPolicyPressure({
      temporaryActionEffect: { favorableNormalizedPoints: 0.2 },
      legislativeEffect: { favorableNormalizedPoints: -0.2 },
    })
  ).toBe(false);
});
