import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Saudi Arabia cabinet mechanics.
 *
 * Saudi Arabia runs the shared economy ministry mechanics. This file owns its
 * settings: the shared map is only the starting point here, and the lookup
 * stops passing it in once Saudi Arabia has settings of its own.
 */
export function saCabinetMechanics(
  shared: Readonly<Record<string, CabinetPositionMechanics>>
): Record<string, CabinetPositionMechanics> {
  return { ...shared };
}
