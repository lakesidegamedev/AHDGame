import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * South Africa cabinet seats.
 *
 * South Africa runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once South Africa has seat ids of its own.
 */
export function zaCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
