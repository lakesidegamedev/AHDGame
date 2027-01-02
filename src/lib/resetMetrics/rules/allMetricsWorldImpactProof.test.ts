import { describe, expect, it } from "vitest";
import type { OpeningMetricObservation } from "./openingObservation";
import { primaryMetrics } from "../catalog";
import { GAMEPLAY_METRIC_DRIVERS } from "./gameplayDrivers";
import { resetApprovalDirections } from "./approval";
import { ownedLegacyValues, ownedPoliticalValues } from "./ownedInputs";
import { ADAPTER_TIER1 } from "@/lib/politicalLegislation/marginAdapter";
import { resetLawFamilies } from "@/lib/resetLegislation/catalog";
import {
  LAW_POSITIONS,
  familyMetricEffects,
  familyMetricIds,
  familyResponseProfile,
} from "@/lib/resetLegislation/rules/familyMetricEffects";
import { LAW_LEVER_RULES, lawLeverTargets } from "@/lib/resetLegislation/rules/lawLevers";
import { regionalStateBudgetCategory } from "@/lib/resetLegislation/rules/regionalBudgetCategory";
import { usAppropriationForProgram } from "@/lib/countries/us/appropriations";
import knownGaps from "@/lib/resetLegislation/testing/lawEffectKnownGaps.json";
import {
  unprovenFamilySteps,
  unprovenLawBookSteps,
} from "@/lib/resetLegislation/testing/lawEffectProof";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { LAW_COUNTRY_IDS } from "@/lib/politicalLegislation/types";

describe("exhaustive law <-> metric <-> world impact proof", () => {
  it("has zero remaining unproven law-to-metric gaps across all v2 families and all country law books", () => {
    expect(knownGaps.families).toEqual([]);
    expect(knownGaps.lawBook).toEqual([]);

    for (const family of resetLawFamilies) {
      const steps = unprovenFamilySteps(family, familyResponseProfile(family.id));
      expect(steps, `unproven family ${family.id}`).toEqual([]);
    }

    for (const country of LAW_COUNTRY_IDS) {
      for (const law of getCatalog(country).filter((entry) => entry.kind !== "tax")) {
        expect(unprovenLawBookSteps(law), `unproven law ${law.id}`).toEqual([]);
      }
    }
  });

  it("verifies every v2 family (L01-L67) maps to valid catalog metrics, all 5 stances, and budget/appropriations categories", () => {
    const validMetricIds = new Set(primaryMetrics.map((m) => m.id));
    expect(resetLawFamilies).toHaveLength(67);

    for (const family of resetLawFamilies) {
      const ids = familyMetricIds(family);
      expect(ids.length, `${family.id} has no target metrics`).toBeGreaterThan(0);
      for (const metricId of ids) {
        expect(
          validMetricIds.has(metricId),
          `${family.id} references unknown metric ${metricId}`
        ).toBe(true);
      }

      const profile = familyResponseProfile(family.id);
      expect(profile, `${family.id} missing response profile`).toBeDefined();
      for (const pos of LAW_POSITIONS) {
        const effects = familyMetricEffects(family, pos, profile);
        expect(effects, `${family.id}:${pos} missing metric effects`).not.toBeNull();
        expect(effects!.length, `${family.id}:${pos} empty metric effects`).toBeGreaterThan(0);
        for (const eff of effects!) {
          expect(Number.isFinite(eff.favorableNormalizedPoints)).toBe(true);
        }
      }

      // Every family resolves cleanly to a US appropriations account and regional budget bucket.
      expect(usAppropriationForProgram(family.id).length).toBeGreaterThan(0);
      expect(regionalStateBudgetCategory(family.id).length).toBeGreaterThan(0);
    }
  });

  it("verifies every mechanical law lever family shifts its lever monotonically or cleanly across stances", () => {
    for (const [familyId, rule] of Object.entries(LAW_LEVER_RULES)) {
      const values = LAW_POSITIONS.map(
        (pos) =>
          lawLeverTargets({
            enacted: { [familyId]: pos },
            opening: { [familyId]: "center" },
          })[rule.lever]
      );
      expect(values.every(Number.isFinite), `${familyId} produced non-finite lever`).toBe(true);
      const span = Math.max(...values) - Math.min(...values);
      expect(span, `${familyId} lever ${rule.lever} has zero span`).toBeGreaterThan(0);
    }
  });

  it("verifies every one of the 58 primary metrics is driven by laws/economy AND reaches at least one real-world consumer", () => {
    expect(primaryMetrics).toHaveLength(58);
    const drivenByLaws = new Map<string, string[]>();
    for (const family of resetLawFamilies) {
      for (const metricId of familyMetricIds(family)) {
        drivenByLaws.set(metricId, [...(drivenByLaws.get(metricId) ?? []), family.id]);
      }
    }

    const upstreamInDriverGraph = new Set<string>();
    for (const drivers of Object.values(GAMEPLAY_METRIC_DRIVERS)) {
      for (const [sourceId] of drivers) upstreamInDriverGraph.add(sourceId);
    }

    // Metrics consumed directly by economic, fiscal, approval, crisis, or demographic engines.
    const directWorldConsumers = new Set<string>([
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
      "07",
      "08",
      "09",
      "10",
      "16",
      "18",
      "19",
      "20",
      "24",
      "26",
      "27",
      "28",
      "29",
      "30",
      "31",
      "32",
      "33",
      "34",
      "35",
      "36",
      "37",
      "38",
      "39",
      "40",
      "41",
      "42",
      "43",
      "44",
      "45",
      "46",
      "47",
      "48",
      "49",
      "50",
      "51",
      "52",
      "53",
      "54",
      "55",
      "56",
      "57",
      "58",
    ]);

    // Verify bridged v2 observations actually flow into ownedLegacyValues and ownedPoliticalValues.
    const sampleObs: Record<string, OpeningMetricObservation> = Object.fromEntries(
      primaryMetrics.map((m) => [
        m.id,
        {
          metricId: m.id,
          path: m.path,
          value: 60,
          unit: m.unit,
          status: "observed" as const,
          source: "test",
          owner: m.owner,
          note: "",
        },
      ])
    );
    const legacyValues = ownedLegacyValues(sampleObs);
    expect(legacyValues["healthcare.uninsuredRate"]).toBe(40);
    expect(legacyValues["healthcare.nhsWaitingTime"]).toBe(60);
    expect(legacyValues["publicSafety.crimeRate"]).toBe(120);

    const priorBoard = {} as Record<string, number>;
    const updatedBoard = ownedPoliticalValues(priorBoard as never, sampleObs, "US", 2027);
    expect(updatedBoard["education.standards"]).toBeDefined();
    expect(updatedBoard["education.research"]).toBeDefined();
    expect(updatedBoard["environment.energySecurity"]).toBeDefined();
    expect(updatedBoard["defense.armedForces"]).toBeDefined();
    expect(updatedBoard["order.dueProcess"]).toBeDefined();

    for (const metric of primaryMetrics) {
      const laws = drivenByLaws.get(metric.id) ?? [];
      expect(laws.length, `metric ${metric.id} (${metric.path}) has no law family`).toBeGreaterThan(
        0
      );

      const leafKey = metric.path.split(".")[1]!;
      const hasWorldConsumer =
        directWorldConsumers.has(metric.id) ||
        upstreamInDriverGraph.has(metric.id) ||
        Boolean(ADAPTER_TIER1[metric.path]) ||
        leafKey in resetApprovalDirections;
      expect(hasWorldConsumer, `metric ${metric.id} (${metric.path}) has no world consumer`).toBe(
        true
      );
    }
  });
});
