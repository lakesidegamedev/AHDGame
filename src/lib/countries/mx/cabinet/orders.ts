import type { MinisterialOrderConfig } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Mexico ministerial orders.
 *
 * Mexico runs the shared economy ministry orders. This file owns its orders:
 * the shared map is only the starting point here, and the lookup stops
 * passing it in once Mexico has orders of its own.
 */
export function mxMinisterialOrders(
  shared: Readonly<Record<string, MinisterialOrderConfig[]>>
): Record<string, MinisterialOrderConfig[]> {
  return { ...shared };
}
