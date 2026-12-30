import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Iran cabinet mechanics.
 *
 * Iran runs the shared economy ministry mechanics. This file owns its
 * settings: the shared map is only the starting point here, and the lookup
 * stops passing it in once Iran has settings of its own.
 */
export function irCabinetMechanics(
  shared: Readonly<Record<string, CabinetPositionMechanics>>
): Record<string, CabinetPositionMechanics> {
  return { ...shared };
}
