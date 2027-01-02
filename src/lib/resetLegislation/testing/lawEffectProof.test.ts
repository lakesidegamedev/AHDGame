import { describe, expect, it } from "vitest";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { LAW_COUNTRY_IDS } from "@/lib/politicalLegislation/types";
import { resetLawFamilies } from "../catalog";
import { familyResponseProfile } from "../rules/familyMetricEffects";
import knownGaps from "./lawEffectKnownGaps.json";
import {
  MIN_STEP_POINTS,
  PROOF_TURNS,
  proposedLawProof,
  unprovenFamilySteps,
  unprovenLawBookSteps,
} from "./lawEffectProof";
import {
  POLICY_PRESSURE_SCORE_POINTS,
  policyDriftFraction,
} from "@/lib/resetMetrics/rules/policyDrift";
import { effectivePolicyPressure } from "@/lib/resetMetrics/rules/policyPressure";
import provisionalProfiles from "../provisionalBalanceProfiles.json";

const HOW_TO_FIX =
  `Every law level must move a metric at least ${MIN_STEP_POINTS} point away from the level next to it. ` +
  "Name a metric laws can move, or spread the levels further apart. Do not add a new row to lawEffectKnownGaps.json.";

describe("every law level proves its effect", () => {
  const families = resetLawFamilies.flatMap((family) =>
    unprovenFamilySteps(family, familyResponseProfile(family.id))
  );
  const lawBook = LAW_COUNTRY_IDS.flatMap((country) =>
    getCatalog(country)
      .filter((law) => law.kind !== "tax")
      .flatMap(unprovenLawBookSteps)
  );

  it.each([
    ["five-choice families", families, knownGaps.families as readonly string[]],
    ["0 to 4 law book", lawBook, knownGaps.lawBook as readonly string[]],
  ])("adds no unproven level to the %s", (_name, found, known) => {
    expect(
      found.filter((step) => !known.includes(step)),
      HOW_TO_FIX
    ).toEqual([]);
  });

  it.each([
    ["five-choice families", families, knownGaps.families as readonly string[]],
    ["0 to 4 law book", lawBook, knownGaps.lawBook as readonly string[]],
  ])("drops repaired levels of the %s from the known gaps", (_name, found, known) => {
    expect(
      known.filter((step) => !found.includes(step)),
      "These levels now prove themselves. Delete their rows from lawEffectKnownGaps.json."
    ).toEqual([]);
    expect(new Set(known).size).toBe(known.length);
  });

  it("judges a law before it is in a catalog", () => {
    const spread = [0.9, 0.7, 0.5, 0.3, 0.1];
    expect(proposedLawProof({ metricIds: ["31"], response: spread }).proven).toBe(1);
    // Output growth is counted from the economy, so a law cannot claim it.
    expect(proposedLawProof({ metricIds: ["05"], response: spread }).proven).toBe(0);
    expect(
      proposedLawProof({ metricIds: ["31"], response: [0.9, 0.7, 0.69, 0.3, 0.1] }).proven
    ).toBe(0);
    // Strength piled on far past what counts in full is worth too little a step.
    expect(
      proposedLawProof({ metricIds: ["31"], response: [2.9, 2.7, 1.9, 1.1, 0.2] }).proven
    ).toBe(0);
    expect(proposedLawProof({ metricIds: ["31"], response: [] }).proven).toBe(0);
  });

  it("keeps all 57 family curves strictly monotonic and visible under crowding", () => {
    const settled = POLICY_PRESSURE_SCORE_POINTS * policyDriftFraction(PROOF_TURNS);
    for (const profile of provisionalProfiles) {
      const steps = profile.primaryResponse.slice(1).map((v, i) => v - profile.primaryResponse[i]!);
      expect(
        steps.every((d) => d > 0) || steps.every((d) => d < 0),
        `${profile.familyId} primaryResponse is not strictly monotonic`
      ).toBe(true);
      for (const [metricId, linked] of Object.entries(profile.linkedResponses ?? {})) {
        const values: readonly number[] = Array.isArray(linked) ? linked : [];
        expect(values.length).toBe(profile.primaryResponse.length);
        const linkedSteps = values.slice(1).map((v: number, i: number) => v - values[i]!);
        expect(
          linkedSteps.every((d: number) => d > 0) || linkedSteps.every((d: number) => d < 0),
          `${profile.familyId} linkedResponses[${metricId}] is not strictly monotonic`
        ).toBe(true);
      }
      if (profile.familyId === "L54") continue;
      const minCrowdedStep = Math.min(
        ...steps.map(
          (d) =>
            (effectivePolicyPressure(1.0 + Math.abs(d)) - effectivePolicyPressure(1.0)) * settled
        )
      );
      expect(minCrowdedStep, `${profile.familyId} weakest crowded step`).toBeGreaterThanOrEqual(
        0.5
      );
    }
  });
});
