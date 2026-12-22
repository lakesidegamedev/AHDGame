import { useSyncExternalStore } from "react";
import { LOW_RAM_CHANGE_EVENT, isLowRamDevice } from "@/lib/browserPreferences";

export const SEASONAL_EFFECTS_STORAGE_KEY = "ahd-seasonal-effects";
const SEASONAL_EFFECTS_EVENT = "ahd-seasonal-effects-change";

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

/**
 * Returns true during the New Year window (December 31 through January 2,
 * local calendar dates), when the navbar logo flips to a New Year medallion.
 */
export function isNewYearHolidayWindow(date: Date = new Date()): boolean {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day === 31) || (month === 0 && day <= 2);
}

/**
 * Returns the year being celebrated during the New Year window (on Dec 31 it
 * returns next year; on Jan 1-2 it returns the current year).
 */
export function newYearCelebrationYear(date: Date = new Date()): number {
  return date.getMonth() === 11 ? date.getFullYear() + 1 : date.getFullYear();
}

export function getSeasonalEffectsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(SEASONAL_EFFECTS_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setSeasonalEffectsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  const value = enabled ? "on" : "off";
  try {
    window.localStorage.setItem(SEASONAL_EFFECTS_STORAGE_KEY, value);
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
  window.dispatchEvent(new Event(SEASONAL_EFFECTS_EVENT));
}

const subscribeNoop = () => () => {};

function subscribeSeasonalEffects(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SEASONAL_EFFECTS_STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(SEASONAL_EFFECTS_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SEASONAL_EFFECTS_EVENT, onStoreChange);
  };
}

/**
 * Hydration-safe hook for seasonal UI availability. Returns false during SSR so
 * the initial markup never diverges across server and client timezones.
 */
export function useHolidaySeason(): boolean {
  return useSyncExternalStore(subscribeNoop, isWinterHolidaySeason, () => false);
}

/** Hydration-safe hook for the Dec 31 through Jan 2 New Year logo swap. */
export function useNewYearHolidayWindow(): boolean {
  return useSyncExternalStore(subscribeNoop, isNewYearHolidayWindow, () => false);
}

/** Hydration-safe hook for the Settings -> Appearance seasonal effects toggle. */
export function useSeasonalEffectsEnabled(): boolean {
  return useSyncExternalStore(subscribeSeasonalEffects, getSeasonalEffectsEnabled, () => true);
}

function subscribeLowRam(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LOW_RAM_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener(LOW_RAM_CHANGE_EVENT, onStoreChange);
  };
}

/**
 * True when both the winter holiday calendar window and the player's seasonal
 * effects preference are enabled, and Low-RAM mode is not suppressing flair.
 */
export function useHolidayEffectsActive(): boolean {
  const inSeason = useHolidaySeason();
  const enabled = useSeasonalEffectsEnabled();
  const lowRam = useSyncExternalStore(
    subscribeLowRam,
    () => isLowRamDevice(),
    () => false
  );
  return inSeason && enabled && !lowRam;
}
