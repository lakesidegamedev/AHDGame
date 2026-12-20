/**
 * Client-safe ministerial action copy.
 *
 * This module has no server-only imports precisely so client components can
 * share the reset hint with the API/turn copy rather than keep a second copy
 * that drifts. Keep it that way: no database, clock, `mongodb`, or `@/app`
 * imports here (the constants module is import-free). Server logic lives in
 * `./ministerialActionPool`.
 */
import {
  MINISTERIAL_ACTION_CAP,
  MINISTERIAL_ACTION_RECHARGE_TURNS,
} from "@/lib/constants/cabinetMechanicsTypes";

export type CabinetActionVersion = "v1" | "v2";

/** Legacy daily reset: the pool refills in full at midnight Eastern Time. */
export const MINISTERIAL_ACTION_RESET_HINT = `Refills to ${MINISTERIAL_ACTION_CAP} actions at midnight Eastern Time.`;

/** Cabinet v2: rechargeActionCharges returns one charge every 24 turns. */
export const MINISTERIAL_ACTION_RECHARGE_HINT = `Recharges 1 action every ${MINISTERIAL_ACTION_RECHARGE_TURNS} turns, up to ${MINISTERIAL_ACTION_CAP}.`;

/** Pick the hint that matches the country's cabinet system version. */
export function ministerialActionResetHint(
  cabinetVersion: CabinetActionVersion | null | undefined
): string {
  return cabinetVersion === "v2" ? MINISTERIAL_ACTION_RECHARGE_HINT : MINISTERIAL_ACTION_RESET_HINT;
}
