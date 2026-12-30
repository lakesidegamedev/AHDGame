import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * Iran cabinet seats.
 *
 * Iran runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once Iran has seat ids of its own.
 */
export function irCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
