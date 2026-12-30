import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * Turkey cabinet seats.
 *
 * Turkey runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once Turkey has seat ids of its own.
 */
export function trCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
