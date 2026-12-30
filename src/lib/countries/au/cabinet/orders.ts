import type { MinisterialOrderConfig } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Australia ministerial orders.
 *
 * Australia runs the shared economy ministry orders. This file owns its orders:
 * the shared map is only the starting point here, and the lookup stops
 * passing it in once Australia has orders of its own.
 */
export function auMinisterialOrders(
  shared: Readonly<Record<string, MinisterialOrderConfig[]>>
): Record<string, MinisterialOrderConfig[]> {
  return { ...shared };
}
