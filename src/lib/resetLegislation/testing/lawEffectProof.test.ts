import { describe, expect, it } from "vitest";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { LAW_COUNTRY_IDS } from "@/lib/politicalLegislation/types";
import { resetLawFamilies } from "../catalog";
import { familyResponseProfile } from "../rules/familyMetricEffects";
import knownGaps from "./lawEffectKnownGaps.json";
import {
  MIN_STEP_POINTS,
  proposedLawProof,
  unprovenFamilySteps,
  unprovenLawBookSteps,
} from "./lawEffectProof";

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
});
