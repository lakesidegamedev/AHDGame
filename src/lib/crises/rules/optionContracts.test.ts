import { describe, expect, it } from "vitest";
import { ALL_CRISIS_TEMPLATES } from "@/lib/crises/templates";

const DURATION_CUT_PHRASES = [
  "reduces crisis duration by",
  "reduces duration by",
  "duration reduced by",
  "cuts duration by",
  "shortens the crisis by",
  "ends the recession",
  "ends the emergency",
  "ends market uncertainty immediately",
];

const GDP_COST_PHRASES = ["% of gdp"];

describe("crisis option copy-to-field contracts", () => {
  it("wires durationReductionTurns or an action whenever option copy promises a turn cut", () => {
    const violations: string[] = [];
    for (const [key, template] of Object.entries(ALL_CRISIS_TEMPLATES)) {
      for (const node of template.interactionDefinition?.decisionTree ?? []) {
        for (const opt of node.options ?? []) {
          const text = opt.description.toLowerCase();
          const promisesCut = DURATION_CUT_PHRASES.some((phrase) => text.includes(phrase));
          if (
            promisesCut &&
            !(opt.durationReductionTurns && opt.durationReductionTurns > 0) &&
            !opt.action
          ) {
            violations.push(`${key}:${node.nodeId}:${opt.optionId}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("wires treasuryCostPctGdp or requiredBudget whenever option copy promises a GDP treasury cost", () => {
    const violations: string[] = [];
    for (const [key, template] of Object.entries(ALL_CRISIS_TEMPLATES)) {
      for (const node of template.interactionDefinition?.decisionTree ?? []) {
        for (const opt of node.options ?? []) {
          const text = opt.description.toLowerCase();
          const promisesGdpCost = GDP_COST_PHRASES.some((phrase) => text.includes(phrase));
          const hasCost =
            (typeof opt.treasuryCostPctGdp === "number" && opt.treasuryCostPctGdp > 0) ||
            (typeof opt.requiredBudget === "number" && opt.requiredBudget > 0) ||
            Boolean(opt.action);
          if (promisesGdpCost && !hasCost) {
            violations.push(`${key}:${node.nodeId}:${opt.optionId}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
