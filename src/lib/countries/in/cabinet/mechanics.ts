import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * India cabinet mechanics.
 *
 * India runs the shared economy ministry mechanics. This file owns its
 * settings: the shared map is only the starting point here, and the lookup
 * stops passing it in once India has settings of its own.
 */
export function inCabinetMechanics(
  shared: Readonly<Record<string, CabinetPositionMechanics>>
): Record<string, CabinetPositionMechanics> {
  return { ...shared };
}
