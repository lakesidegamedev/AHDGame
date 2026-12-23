import { describe, expect, it } from "vitest";
import {
  TECH_GRID_CASCADE_MAX_RUNG,
  TECH_GRID_CASCADE_RUNGS,
  resolveNextTechGridCascadeRung,
  techGridCascadeTemplateKeyForRung,
} from "./techGridCascade";

describe("techGridCascade rules", () => {
  it("maps rungs 1..4 to template keys and rejects out-of-range rungs", () => {
    expect(TECH_GRID_CASCADE_RUNGS).toHaveLength(4);
    expect(techGridCascadeTemplateKeyForRung(1)).toBe("tech_grid_cascade_solar_surge");
    expect(techGridCascadeTemplateKeyForRung(2)).toBe("tech_grid_cascade_grid_collapse");
    expect(techGridCascadeTemplateKeyForRung(3)).toBe("tech_grid_cascade_credit_freeze");
    expect(techGridCascadeTemplateKeyForRung(4)).toBe("tech_grid_cascade_continental_shock");
    expect(techGridCascadeTemplateKeyForRung(0)).toBeNull();
    expect(techGridCascadeTemplateKeyForRung(5)).toBeNull();
  });

  it("advances cleanly from rung 1 to rung 4 and stops after the continental shock", () => {
    expect(resolveNextTechGridCascadeRung([])).toBe(0);
    expect(resolveNextTechGridCascadeRung([{ rung: 1, status: "active" }])).toBe(0);
    expect(resolveNextTechGridCascadeRung([{ rung: 1, status: "resolved" }])).toBe(2);
    expect(
      resolveNextTechGridCascadeRung([
        { rung: 1, status: "resolved" },
        { rung: 2, status: "resolved" },
      ])
    ).toBe(3);
    expect(
      resolveNextTechGridCascadeRung([
        { rung: 1, status: "resolved" },
        { rung: 2, status: "resolved" },
        { rung: 3, status: "resolved" },
      ])
    ).toBe(TECH_GRID_CASCADE_MAX_RUNG);
    expect(
      resolveNextTechGridCascadeRung([
        { rung: 1, status: "resolved" },
        { rung: 2, status: "resolved" },
        { rung: 3, status: "resolved" },
        { rung: 4, status: "resolved" },
      ])
    ).toBe(0);
  });

  it("never advances while any rung is still active", () => {
    expect(
      resolveNextTechGridCascadeRung([
        { rung: 1, status: "resolved" },
        { rung: 2, status: "active" },
      ])
    ).toBe(0);
  });
});
