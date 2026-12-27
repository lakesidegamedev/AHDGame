import { describe, expect, it } from "vitest";
import type { CrisisDecisionNode, CrisisEffect } from "@/lib/db/types/crisis";
import { ALL_CRISIS_TEMPLATES } from "@/lib/crises/templates";
import { allLivingConflictDefs } from "@/lib/livingConflict/registry";
import { isValidCrisisMetricPath } from "./metricPath";

function collectNodeEffects(
  nodes: readonly CrisisDecisionNode[] | undefined,
  prefix: string,
  out: Array<{ source: string; effect: CrisisEffect }>
): void {
  for (const node of nodes ?? []) {
    for (const opt of node.options ?? []) {
      for (const effect of opt.effects ?? []) {
        out.push({ source: `${prefix}:${node.nodeId}:${opt.optionId}`, effect });
      }
    }
    for (const [role, opts] of Object.entries(node.optionsByRole ?? {})) {
      for (const opt of opts ?? []) {
        for (const effect of opt.effects ?? []) {
          out.push({ source: `${prefix}:${node.nodeId}:${role}:${opt.optionId}`, effect });
        }
      }
    }
    for (const effect of node.outcomeEffects ?? []) {
      out.push({ source: `${prefix}:${node.nodeId}:outcome`, effect });
    }
  }
}

describe("crisis metric path allowlist", () => {
  it("rejects unknown categories and fields", () => {
    expect(isValidCrisisMetricPath("economy", "nonexistentField")).toBe(false);
    expect(isValidCrisisMetricPath("society", "nonexistentField")).toBe(false);
    expect(isValidCrisisMetricPath(null, "gdpGrowth")).toBe(false);
    expect(isValidCrisisMetricPath("economic", null)).toBe(false);
  });

  it("validates every metric effect in ALL_CRISIS_TEMPLATES", () => {
    const invalid: string[] = [];
    for (const [key, template] of Object.entries(ALL_CRISIS_TEMPLATES)) {
      const effects: Array<{ source: string; effect: CrisisEffect }> = [];
      for (const effect of template.effects ?? []) {
        effects.push({ source: `${key}:template`, effect });
      }
      collectNodeEffects(template.interactionDefinition?.decisionTree, key, effects);
      for (const { source, effect } of effects) {
        if (effect.targetType !== "metric") continue;
        if (!isValidCrisisMetricPath(effect.metricCategory, effect.metricField)) {
          invalid.push(`${source} -> ${effect.metricCategory}.${effect.metricField}`);
        }
      }
    }
    expect(invalid).toEqual([]);
  });

  it("validates every metric effect in every living-conflict definition", () => {
    const invalid: string[] = [];
    for (const def of allLivingConflictDefs()) {
      const checkRoleEffects = (
        roleEffects: Record<string, readonly CrisisEffect[] | undefined> | undefined,
        prefix: string
      ) => {
        for (const [role, list] of Object.entries(roleEffects ?? {})) {
          for (const effect of list ?? []) {
            if (effect.targetType !== "metric") continue;
            if (!isValidCrisisMetricPath(effect.metricCategory, effect.metricField)) {
              invalid.push(`${prefix}:${role} -> ${effect.metricCategory}.${effect.metricField}`);
            }
          }
        }
      };

      for (const phase of def.phases) {
        checkRoleEffects(phase.passiveEffects, `${def.key}:phase:${phase.key}:passive`);
        for (const event of phase.events ?? []) {
          checkRoleEffects(event.effects, `${def.key}:event:${event.key}:effects`);
          if (event.response) {
            for (const [role, node] of Object.entries(event.response.decisionTrees)) {
              if (!node) continue;
              const collected: Array<{ source: string; effect: CrisisEffect }> = [];
              collectNodeEffects([node], `${def.key}:event:${event.key}:${role}`, collected);
              for (const { source, effect } of collected) {
                if (effect.targetType !== "metric") continue;
                if (!isValidCrisisMetricPath(effect.metricCategory, effect.metricField)) {
                  invalid.push(`${source} -> ${effect.metricCategory}.${effect.metricField}`);
                }
              }
            }
            for (const outcome of event.response.outcomes ?? []) {
              checkRoleEffects(
                outcome.effectsByRole,
                `${def.key}:event:${event.key}:outcome:${outcome.outcomeId}`
              );
            }
          }
          if (event.negotiation) {
            const collected: Array<{ source: string; effect: CrisisEffect }> = [];
            collectNodeEffects(
              event.negotiation.decisionTree,
              `${def.key}:event:${event.key}:negotiation`,
              collected
            );
            for (const { source, effect } of collected) {
              if (effect.targetType !== "metric") continue;
              if (!isValidCrisisMetricPath(effect.metricCategory, effect.metricField)) {
                invalid.push(`${source} -> ${effect.metricCategory}.${effect.metricField}`);
              }
            }
          }
        }
      }
    }
    expect(invalid).toEqual([]);
  });
});
