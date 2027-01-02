import { describe, expect, it } from "vitest";
import { primaryMetrics } from "../catalog";
import { evaluateResetApprovalModifiers } from "./approval";
import type { OpeningMetricObservation } from "./openingObservation";

function makeObservations(
  values: Record<string, number>
): Record<string, OpeningMetricObservation> {
  const out: Record<string, OpeningMetricObservation> = {};
  for (const metric of primaryMetrics) {
    if (values[metric.id] === undefined) continue;
    out[metric.id] = {
      metricId: metric.id,
      path: metric.path,
      owner: metric.owner,
      value: values[metric.id]!,
      status: "derived",
      source: "test",
      note: "test",
    };
  }
  return out;
}

describe("Metrics v2 security and defense approval modifiers", () => {
  const context = { countryId: "US", preset: "1991-default", year: 1991 };

  it("evaluates strong_defense directly from metric 57 (militaryReadiness) without nationalPride", () => {
    const strong = evaluateResetApprovalModifiers(makeObservations({ "57": 88 }), context);
    const weak = evaluateResetApprovalModifiers(makeObservations({ "57": 72 }), context);

    expect(strong.map((m) => m.id)).toContain("strong_defense");
    expect(weak.map((m) => m.id)).not.toContain("strong_defense");
  });

  it("awards energy_secure on low risk band and energy_insecurity on high exposure for metric 58", () => {
    const secure = evaluateResetApprovalModifiers(makeObservations({ "58": 20 }), context);
    const neutral = evaluateResetApprovalModifiers(makeObservations({ "58": 45 }), context);
    const vulnerable = evaluateResetApprovalModifiers(makeObservations({ "58": 78 }), context);

    expect(secure.map((m) => m.id)).toContain("energy_secure");
    expect(secure.map((m) => m.id)).not.toContain("energy_insecurity");

    expect(neutral.map((m) => m.id)).not.toContain("energy_secure");
    expect(neutral.map((m) => m.id)).not.toContain("energy_insecurity");

    expect(vulnerable.map((m) => m.id)).toContain("energy_insecurity");
    expect(vulnerable.map((m) => m.id)).not.toContain("energy_secure");
    expect(vulnerable.find((m) => m.id === "energy_insecurity")?.effect).toBe(-2);
  });
});
