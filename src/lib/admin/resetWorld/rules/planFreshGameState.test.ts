import { describe, expect, it } from "vitest";
import { PASS_THROUGH_PHASE_IN_TURNS } from "@/lib/corporations/rules/passThroughTax";
import { planFreshGameState, type FreshGameStateInputs } from "./planFreshGameState";

const opening: FreshGameStateInputs = {
  preset: "1991-default",
  startingParties: "default",
  resetDate: { year: 1991, week: 5, startingYear: 1991, currentYear: 1991, currentTurn: 5 },
  now: new Date("2026-01-01T00:00:00Z"),
  worldEpochId: "epoch",
  resetWorldId: "reset",
  selectedVersions: { metrics: "v2", legislation: "v1", cabinet: "v2", demographics: "v1" },
  preIteration: false,
};

describe("planFreshGameState", () => {
  it("uses the supplied world identity and anchors opening stamps to the reset turn", () => {
    const { set, unset } = planFreshGameState(opening);

    expect(set).toMatchObject({
      worldEpochId: "epoch",
      worldEpochStartedAt: opening.now,
      resetWorldId: "reset",
      currentTurn: 5,
      resetStartDate: { year: 1991, week: 5 },
      startingYear: 1991,
      currentYear: 1991,
      hardwareInputReliefStartTurn: 5,
      stockHoldingTaxStartTurn: 5,
      passThroughOwnerTaxStartTurn: 5 - PASS_THROUGH_PHASE_IN_TURNS,
      nppCeoPayStartTurn: 5,
      buildDeliverySettledTurn: 4,
      manuallyEnabledSeats: ["secretary_of_education"],
      resetSystemSelections: opening.selectedVersions,
    });
    expect(unset).toMatchObject({
      lastCensusYear: "",
      resetVersionSeeds: "",
      demographicFlowAttempt: "",
      producerOpening: "",
      economyReset: "",
      lastMarketTickAt: "",
      subhourTickAttempts: "",
      preIteration: "",
    });
    expect(set).not.toHaveProperty("preIteration");
    expect(set).not.toHaveProperty("iteration");
    expect(set).not.toHaveProperty("iterationHistory");
  });

  it("starts the founding phase and registers the incoming iteration only once", () => {
    const alpha = { type: "Alpha", number: 1 } as const;
    const beta = { type: "Beta", number: 1 } as const;
    const { set, unset } = planFreshGameState({
      ...opening,
      iteration: beta,
      iterationHistory: [beta, alpha],
      preIteration: true,
    });

    expect(set).toMatchObject({
      iteration: beta,
      iterationHistory: [alpha, beta],
      preIteration: { active: true, startedTurn: 1 },
      preIterationTurns: 0,
    });
    expect(unset).not.toHaveProperty("preIteration");
  });
});
