import type { ActiveModifier } from "@/lib/approval/activeModifier";

/** Effect key cabinets use for the public's view of the government itself. */
export const CABINET_APPROVAL_KEY = "governmentApproval";

/** Approval points for one unit of a cabinet effect: a 0.05 order is worth one point. */
export const CABINET_APPROVAL_POINTS_PER_EFFECT = 20;

/** Most the whole cabinet can add to or take from national approval, in points. */
export const CABINET_APPROVAL_CAP = 2;

/** An older snapshot is from a cabinet that has stopped acting. */
const MAX_SNAPSHOT_AGE_TURNS = 2;

type Deltas = Readonly<Record<string, number>>;

function approvalIn(deltas: Deltas): number {
  let sum = 0;
  for (const [path, value] of Object.entries(deltas))
    if (path.slice(path.lastIndexOf(".") + 1) === CABINET_APPROVAL_KEY) sum += value;
  return sum;
}

/**
 * Approval points a cabinet's standing effects are worth nationally. A regional
 * effect counts for the share of the population that lives there.
 */
export function cabinetApprovalPoints(
  effects: { national: Deltas; regional: Readonly<Record<string, Deltas>> },
  populationShare: (regionId: string) => number
): number {
  let units = approvalIn(effects.national);
  for (const [regionId, deltas] of Object.entries(effects.regional))
    units += approvalIn(deltas) * populationShare(regionId);
  const points = units * CABINET_APPROVAL_POINTS_PER_EFFECT;
  return Math.max(-CABINET_APPROVAL_CAP, Math.min(CABINET_APPROVAL_CAP, points));
}

/** The line shown in the approval breakdown, or null when there is nothing to show. */
export function cabinetApprovalModifier(
  snapshot: { approvalPoints?: number; turn: number } | null | undefined,
  turn: number
): ActiveModifier | null {
  if (!snapshot || turn - snapshot.turn > MAX_SNAPSHOT_AGE_TURNS) return null;
  const effect = Math.round((snapshot.approvalPoints ?? 0) * 10) / 10;
  if (!effect) return null;
  return {
    id: "cabinet_actions",
    label: "Cabinet policies and orders",
    effect,
    marginEffect: 0,
    source: "cabinet",
  };
}
