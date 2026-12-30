import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * India cabinet seats.
 *
 * India runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once India has seat ids of its own.
 */
export function inCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
