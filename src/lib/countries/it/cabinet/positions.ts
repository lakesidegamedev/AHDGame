import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * Italy cabinet seats.
 *
 * Italy runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once Italy has seat ids of its own.
 */
export function itCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
