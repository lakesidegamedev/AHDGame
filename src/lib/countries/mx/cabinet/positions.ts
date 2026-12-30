import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * Mexico cabinet seats.
 *
 * Mexico runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once Mexico has seat ids of its own.
 */
export function mxCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
