import type { MinisterialOrderConfig } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * South Africa ministerial orders.
 *
 * South Africa runs the shared economy ministry orders. This file owns its orders:
 * the shared map is only the starting point here, and the lookup stops
 * passing it in once South Africa has orders of its own.
 */
export function zaMinisterialOrders(
  shared: Readonly<Record<string, MinisterialOrderConfig[]>>
): Record<string, MinisterialOrderConfig[]> {
  return { ...shared };
}
