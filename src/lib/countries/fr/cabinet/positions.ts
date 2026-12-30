import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * France cabinet seats.
 *
 * France runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once France has seat ids of its own.
 */
export function frCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
