import { useSyncExternalStore } from "react";

/**
 * Returns true during the winter holiday window (December 1 through January 6,
 * local calendar dates). Seasonal navbar flair turns on and off automatically
 * around this window without requiring a manual revert.
 */
export function isWinterHolidaySeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day >= 1) || (month === 0 && day <= 6);
}

const subscribeNoop = () => () => {};

/**
 * Hydration-safe hook for seasonal UI flair. Returns false during SSR so the
 * initial markup never diverges across server and client timezones.
 */
export function useHolidaySeason(): boolean {
  return useSyncExternalStore(subscribeNoop, isWinterHolidaySeason, () => false);
}
