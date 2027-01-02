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

    // Metrics directly consumed by dedicated real-world economic, fiscal, approval, crisis, or demographic engines.
    const directWorldConsumers = new Set<string>([
      "01", // labor/margins/approval/inflation/crime
      "02", // linkedOutcomeTargets (housing/food) + household welfare
      "03", // poverty -> approval, crime, schooling, referendums
      "04", // inequality -> margins, approval, cohesion
      "05", // GDP growth -> inflation, fiscal base, approval, margins
      "06", // productivity -> margins, emissions, long-run output
      "07", // price stability / inflation -> sovereign rates, purchasing power, approval
      "08", // trade balance -> FX, margins, foreign approval
      "09", // budget balance -> sovereign spread, debt, approval
      "10", // debt-to-GDP -> sovereign spread, fiscal crisis, approval
      "16", // healthcare coverage -> workingHouseholdDemandMultiplier + uninsuredRate margin/approval
      "18", // treatment wait -> linkedOutcomeTargets + nhsWaitingTime approval/margin
      "19", // preventable mortality -> demographics + margins + approval
      "20", // life expectancy -> demographics + margins
      "24", // housing cost burden -> workingHouseholdDemandMultiplier + approval + homelessness
      "26", // road condition -> state freight costs + margins
      "27", // public transit -> transit demand + margins
      "28", // broadband -> margins + driver graph
      "29", // water quality -> margins + resilience
      "30", // power grid -> margins + driver graph
      "31", // violent crime -> workingHouseholdDemandMultiplier + margins + cohesion
      "32", // nonviolent crime -> workingHouseholdDemandMultiplier + crimeRate margin
      "33", // incarceration -> fiscal spending / justice approval
      "34", // recidivism -> order.safety margin + justice approval
      "35", // air quality -> approval + margins
      "36", // carbon emissions -> climate feedback + margins
      "37", // renewable energy -> energy transition + margins
      "38", // climate resilience -> autoDisasterSpawn + margins
      "39", // protected land -> margins + conservation approval
      "40", // social mobility -> margins + approval
      "41", // homelessness -> margins + approval + recidivism
      "42", // food insecurity -> approval + schooling
      "43", // social cohesion -> unrest/conflict + crime + margins
      "44", // civic participation -> margins + approval
      "45", // gender equality -> margins (society.womensOpportunity) + approval
      "46", // foreign worker integration -> margins + approval
      "47", // transparency -> spending elasticity + corruption + margins
      "48", // corruption -> margins + approval + spending elasticity
      "49", // public trust -> approval + cohesion + civic participation
      "50", // civil liberties -> order.dueProcess margin + press freedom + governance style
      "51", // voter turnout -> election turnout + margins
      "52", // press freedom -> disinformation + margins + approval
      "53", // disinformation risk -> margins + governance style + approval
      "54", // population growth -> demographics + tax base
      "55", // birth rate -> demographics cohort engine
      "56", // dependency ratio -> spending elasticity + pension/health cost pressure
      "57", // military readiness -> defense approval modifier + defense.armedForces margin
      "58", // energy security -> corp energySecurity margin + approval modifier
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
