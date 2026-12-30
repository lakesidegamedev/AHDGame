import type { CabinetPositionDef } from "@/lib/constants/cabinetPositions";

/**
 * South Korea cabinet seats.
 *
 * South Korea runs the shared economy ministry list. This file owns its seats: the
 * shared list is only the starting point here, and the lookup stops passing
 * it in once South Korea has seat ids of its own.
 */
export function krCabinetPositions(
  shared: ReadonlyArray<CabinetPositionDef>
): ReadonlyArray<CabinetPositionDef> {
  return shared;
}
