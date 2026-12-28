import { describe, expect, it } from "vitest";
import type { CrisisEffect } from "@/lib/db/types/crisis";
import { ERA_ROSTER } from "@/lib/world/eraRoster";
import { isValidCrisisMetricPath } from "./rules/metricPath";
import { isTemplateAllowedInYear } from "./crisisEraWindow";
import { ALL_CRISIS_TEMPLATES } from "./templates";
import { EUROPE_1950S_CRISIS_TEMPLATES } from "./europe1950sTemplates";
import { leavingTheBlocTemplate, losingAnAllyTemplate } from "./blocBreakTemplates";

const AUTOMATIC = Object.entries(EUROPE_1950S_CRISIS_TEMPLATES);
const EVERY = [
  ...AUTOMATIC,
  ["leaving", leavingTheBlocTemplate()] as const,
  ["losing", losingAnAllyTemplate("HU", "Hungary")] as const,
];

describe("crises of 1950s Europe", () => {
  it.each(AUTOMATIC)("%s can strike the 1953 world and no later one", (key, template) => {
    expect(ALL_CRISIS_TEMPLATES[key]).toBe(template);
    expect(isTemplateAllowedInYear(template, 1953)).toBe(true);
    expect(isTemplateAllowedInYear(template, 1979)).toBe(false);
    const { default: _default, latent: _latent, ...tiers } = ERA_ROSTER["1953-default"];
    const present = Object.values(tiers).flat() as string[];
    for (const country of template.geo!.countries!) expect(present, key).toContain(country);
  });

  it.each(EVERY)("%s gives real, distinct choices whose effects land", (_key, template) => {
    const tree = template.interactionDefinition!.decisionTree;
    const options = tree[0]!.options!;
    expect(options.length).toBeGreaterThanOrEqual(2);
    const effects: CrisisEffect[] = [...template.effects, ...options.flatMap((o) => o.effects)];
    for (const effect of effects) {
      if (effect.targetType === "metric")
        expect(isValidCrisisMetricPath(effect.metricCategory, effect.metricField)).toBe(true);
    }
    for (const option of options) {
      expect(option.effects.length).toBeGreaterThan(0);
      expect(tree.some((node) => node.nodeId === option.nextNodeId)).toBe(true);
      const spread = option.action?.kind === "spawnFollowUpCrisis" ? option.action : null;
      if (spread) expect(ALL_CRISIS_TEMPLATES[spread.templateKey]).toBeDefined();
    }
  });
});
