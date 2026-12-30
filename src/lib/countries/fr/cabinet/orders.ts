import type { MinisterialOrderConfig } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * France ministerial orders.
 *
 * France runs the shared economy ministry orders. This file owns its orders:
 * the shared map is only the starting point here, and the lookup stops
 * passing it in once France has orders of its own.
 */
export function frMinisterialOrders(
  shared: Readonly<Record<string, MinisterialOrderConfig[]>>
): Record<string, MinisterialOrderConfig[]> {
  return { ...shared };
}
