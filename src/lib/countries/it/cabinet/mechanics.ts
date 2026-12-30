import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Italy cabinet mechanics.
 *
 * Italy runs the shared economy ministry mechanics. This file owns its
 * settings: the shared map is only the starting point here, and the lookup
 * stops passing it in once Italy has settings of its own.
 */
export function itCabinetMechanics(
  shared: Readonly<Record<string, CabinetPositionMechanics>>
): Record<string, CabinetPositionMechanics> {
  return { ...shared };
}
