import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * Brazil cabinet seats.
 *
 * Brazil runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once Brazil has seat ids of its own.
 */
export function brCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
