/**
 * Mexico ministerial orders.
 *
 * Starts from the shared ministry orders. Mexico's own orders replace this
 * when the country cabinet is written.
 */
import type { MinisterialOrderConfig } from "@/lib/constants/cabinetMechanicsTypes";
import { SHARED_MINISTERIAL_ORDERS } from "@/lib/constants/sharedCabinetPowers";

export const MX_MINISTERIAL_ORDERS: Record<string, MinisterialOrderConfig[]> =
  SHARED_MINISTERIAL_ORDERS;
