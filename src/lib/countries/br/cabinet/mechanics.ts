import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Brazil cabinet mechanics.
 *
 * Brazil runs the shared economy ministry mechanics. This file owns its
 * settings: the shared map is only the starting point here, and the lookup
 * stops passing it in once Brazil has settings of its own.
 */
export function brCabinetMechanics(
  shared: Readonly<Record<string, CabinetPositionMechanics>>
): Record<string, CabinetPositionMechanics> {
  return { ...shared };
}
