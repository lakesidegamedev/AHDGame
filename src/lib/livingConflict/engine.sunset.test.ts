import { describe, expect, it } from "vitest";
import { RUSSIA_UKRAINE_DEF } from "./defs/russiaUkraine";
import { effectiveConflictUntilYear, emptyConflictState, settleExpiredConflict } from "./engine";
import type { LivingConflictDef, LivingConflictState } from "./types";

function openState(
  defKey: string,
  overrides: Partial<LivingConflictState> = {}
): LivingConflictState {
  return {
    ...emptyConflictState(defKey),
    hasOpened: true,
    status: "active",
    phaseLevel: 3,
    intensity: 62,
    openedYear: 2022,
    phaseTurns: 18,
    totalTurns: 40,
    ...overrides,
  };
}

describe("living conflict era sunset", () => {
  it("keeps Russia-Ukraine active through untilYear + 1 and settles it by 2041", () => {
    const active2028 = settleExpiredConflict(
      RUSSIA_UKRAINE_DEF,
      openState(RUSSIA_UKRAINE_DEF.key),
      2028
    );
    expect(active2028.expired).toBe(false);
    expect(active2028.state.status).toBe("active");

    const expired2029 = settleExpiredConflict(
      RUSSIA_UKRAINE_DEF,
      openState(RUSSIA_UKRAINE_DEF.key),
      2029
    );
    expect(expired2029.expired).toBe(true);
    expect(expired2029.state.status).toBe("settled");
    expect(expired2029.state.intensity).toBe(0);
    expect(expired2029.state.pressure).toEqual({});

    const expired2041 = settleExpiredConflict(
      RUSSIA_UKRAINE_DEF,
      openState(RUSSIA_UKRAINE_DEF.key),
      2041
    );
    expect(expired2041.expired).toBe(true);
    expect(expired2041.state.status).toBe("settled");
    expect(expired2041.state.phaseLevel).toBe(6);
  });

  it("respects preset opening window extensions before settling", () => {
    const def: Pick<LivingConflictDef, "untilYear" | "presetOpeningWindows" | "phases"> = {
      untilYear: 2027,
      presetOpeningWindows: [
        {
          preset: "2027-default",
          disposition: "inherited",
          fromYear: 2024,
          untilYear: 2033,
        },
      ],
      phases: [
        {
          level: 1,
          key: "p1",
          label: "Phase 1",
          summary: "s",
          advancePressure: 100,
          decisionTrees: {},
          events: [],
        },
        {
          level: 4,
          key: "p4",
          label: "Phase 4",
          summary: "s",
          advancePressure: 100,
          decisionTrees: {},
          events: [],
        },
      ],
    };

    const extendedState = openState("test_conflict", {
      openingProvenance: {
        preset: "2027-default",
        evidenceAsOf: "2027-01-01",
        sourceUrls: [],
        scale: "modeled_continuity",
      },
      openingDisposition: "inherited",
    });

    expect(effectiveConflictUntilYear(def, extendedState)).toBe(2033);
    expect(settleExpiredConflict(def, extendedState, 2034).expired).toBe(false);
    expect(settleExpiredConflict(def, extendedState, 2035).expired).toBe(true);
    expect(settleExpiredConflict(def, extendedState, 2035).state.phaseLevel).toBe(4);
  });

  it("does not mark dormant or already closed conflicts as newly settled", () => {
    const dormant = emptyConflictState(RUSSIA_UKRAINE_DEF.key);
    const result = settleExpiredConflict(RUSSIA_UKRAINE_DEF, dormant, 2041);
    expect(result.expired).toBe(false);
    expect(result.state.status).toBe("dormant");
  });
});
