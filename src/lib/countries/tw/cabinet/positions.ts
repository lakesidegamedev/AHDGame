import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * Taiwan cabinet seats.
 *
 * Taiwan runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once Taiwan has seat ids of its own.
 */
export function twCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
