export const TECH_GRID_CASCADE_FAMILY = "tech_grid_cascade";
export const TECH_GRID_CASCADE_FROM_YEAR = 2020;
export const TECH_GRID_CASCADE_UNTIL_YEAR = 2100;

export interface TechGridCascadeRungSpec {
  rung: number;
  templateKey: string;
  label: string;
  durationTurns: number;
}

export const TECH_GRID_CASCADE_RUNGS: readonly TechGridCascadeRungSpec[] = [
  {
    rung: 1,
    templateKey: "tech_grid_cascade_solar_surge",
    label: "Geomagnetic and Orbital Surge",
    durationTurns: 6,
  },
  {
    rung: 2,
    templateKey: "tech_grid_cascade_grid_collapse",
    label: "Cascading Grid and Cloud Failure",
    durationTurns: 8,
  },
  {
    rung: 3,
    templateKey: "tech_grid_cascade_credit_freeze",
    label: "Tech Credit and Supply-Chain Freeze",
    durationTurns: 8,
  },
  {
    rung: 4,
    templateKey: "tech_grid_cascade_continental_shock",
    label: "Continental Compound Shock",
    durationTurns: 10,
  },
] as const;

export const TECH_GRID_CASCADE_MAX_RUNG =
  TECH_GRID_CASCADE_RUNGS[TECH_GRID_CASCADE_RUNGS.length - 1].rung;

export function techGridCascadeTemplateKeyForRung(rung: number): string | null {
  const match = TECH_GRID_CASCADE_RUNGS.find((entry) => entry.rung === rung);
  return match ? match.templateKey : null;
}

export interface TechGridCascadeHistoryEntry {
  rung: number;
  status: string;
}

/**
 * Determine the next rung to spawn for the Tech Grid Cascade chain.
 * Returns 0 when no rung has started, a rung is still active, or the final
 * continental shock rung has already resolved.
 */
export function resolveNextTechGridCascadeRung(
  entries: readonly TechGridCascadeHistoryEntry[]
): number {
  if (entries.length === 0) return 0;
  if (entries.some((entry) => entry.status === "active")) return 0;

  let highestResolved = 0;
  for (const entry of entries) {
    if (entry.status === "resolved" && entry.rung > highestResolved) {
      highestResolved = entry.rung;
    }
  }
  if (highestResolved <= 0 || highestResolved >= TECH_GRID_CASCADE_MAX_RUNG) {
    return 0;
  }
  return highestResolved + 1;
}
