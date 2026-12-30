import type { MinisterialOrderConfig } from "@/lib/constants/cabinetMechanicsTypes";

/**
 * Saudi Arabia ministerial orders.
 *
 * Saudi Arabia runs the shared economy ministry orders. This file owns its orders:
 * the shared map is only the starting point here, and the lookup stops
 * passing it in once Saudi Arabia has orders of its own.
 */
export function saMinisterialOrders(
  shared: Readonly<Record<string, MinisterialOrderConfig[]>>
): Record<string, MinisterialOrderConfig[]> {
  return { ...shared };
}
