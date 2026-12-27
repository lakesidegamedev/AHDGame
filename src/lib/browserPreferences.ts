import { isSupportedLocale, type Locale } from "@/i18n/locales";

export const BROWSER_PREFERENCES_STORAGE_KEY = "ahd-browser-preferences-v1";
export const LOW_RAM_CHANGE_EVENT = "ahd-low-ram-change";

export type LowRamMode = "auto" | "on" | "off";

export interface BrowserPreferences {
  reducedMotion: boolean;
  highContrast: boolean;
  lowRamMode: LowRamMode;
  language: Locale;
  gameSounds: boolean;
  masterVolume: number;
  eventSounds: boolean;
  audioCustomized: boolean;
}

export const DEFAULT_BROWSER_PREFERENCES: BrowserPreferences = {
  reducedMotion: false,
  highContrast: false,
  lowRamMode: "auto",
  language: "en",
  gameSounds: true,
  masterVolume: 70,
  eventSounds: true,
  audioCustomized: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resolve KitKat-style low-RAM mode from explicit preference plus device/network hints.
 * Treats <= 2 GiB deviceMemory, Save-Data, or Android WebView hosts with <= 2 cores as low-RAM.
 */
export function resolveLowRamMode(
  mode: LowRamMode,
  signals?: {
    deviceMemory?: number;
    saveData?: boolean;
    hardwareConcurrency?: number;
    userAgent?: string;
    storeApp?: boolean;
  }
): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;

  const deviceMemory = signals?.deviceMemory;
  if (typeof deviceMemory === "number" && Number.isFinite(deviceMemory) && deviceMemory <= 2) {
    return true;
  }
  if (signals?.saveData === true) {
    return true;
  }

  const ua = signals?.userAgent ?? "";
  const isAndroid = ua.toLowerCase().includes("android");
  const isStoreAndroid = isAndroid && (signals?.storeApp === true || ua.includes("AHDClient"));
  const cores = signals?.hardwareConcurrency;
  if (isStoreAndroid && typeof cores === "number" && Number.isFinite(cores) && cores <= 2) {
    return true;
  }
  return false;
}

function readNavigatorLowRamSignals(): Parameters<typeof resolveLowRamMode>[1] {
  if (typeof navigator === "undefined") return {};
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  const storeApp =
    typeof document !== "undefined" && document.documentElement.dataset.storeApp === "true";
  return {
    deviceMemory: nav.deviceMemory,
    saveData: nav.connection?.saveData,
    hardwareConcurrency: nav.hardwareConcurrency,
    userAgent: nav.userAgent ?? "",
    storeApp,
  };
}

/**
 * Synchronous runtime check for whether Low-RAM mode is active on this client.
 */
export function isLowRamDevice(mode?: LowRamMode): boolean {
  if (mode !== undefined) {
    return resolveLowRamMode(mode, readNavigatorLowRamSignals());
  }
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.lowRam;
    if (attr === "true") return true;
    if (attr === "false") return false;
  }
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(BROWSER_PREFERENCES_STORAGE_KEY);
      if (stored !== null) {
        const parsed = parseBrowserPreferences(stored);
        return resolveLowRamMode(parsed.lowRamMode, readNavigatorLowRamSignals());
      }
    } catch {
      // Ignore storage access errors and fall back to auto signals.
    }
  }
  return resolveLowRamMode("auto", readNavigatorLowRamSignals());
}

/**
 * Browser preferences are intentionally defensive because players can import
 * this JSON from another device (or edit localStorage by hand).
 */
export function parseBrowserPreferences(value: unknown): BrowserPreferences {
  const parsed =
    typeof value === "string"
      ? (() => {
          try {
            return JSON.parse(value) as unknown;
          } catch {
            return null;
          }
        })()
      : value;

  if (!isRecord(parsed)) return { ...DEFAULT_BROWSER_PREFERENCES };

  const lowRamMode: LowRamMode =
    parsed.lowRamMode === "auto" || parsed.lowRamMode === "on" || parsed.lowRamMode === "off"
      ? parsed.lowRamMode
      : DEFAULT_BROWSER_PREFERENCES.lowRamMode;

  return {
    reducedMotion:
      typeof parsed.reducedMotion === "boolean"
        ? parsed.reducedMotion
        : DEFAULT_BROWSER_PREFERENCES.reducedMotion,
    highContrast:
      typeof parsed.highContrast === "boolean"
        ? parsed.highContrast
        : DEFAULT_BROWSER_PREFERENCES.highContrast,
    lowRamMode,
    language:
      typeof parsed.language === "string" && isSupportedLocale(parsed.language)
        ? parsed.language
        : DEFAULT_BROWSER_PREFERENCES.language,
    gameSounds:
      typeof parsed.gameSounds === "boolean"
        ? parsed.gameSounds
        : DEFAULT_BROWSER_PREFERENCES.gameSounds,
    masterVolume:
      typeof parsed.masterVolume === "number" && Number.isFinite(parsed.masterVolume)
        ? Math.round(Math.min(100, Math.max(0, parsed.masterVolume)))
        : DEFAULT_BROWSER_PREFERENCES.masterVolume,
    eventSounds:
      typeof parsed.eventSounds === "boolean"
        ? parsed.eventSounds
        : DEFAULT_BROWSER_PREFERENCES.eventSounds,
    audioCustomized:
      typeof parsed.audioCustomized === "boolean"
        ? parsed.audioCustomized
        : DEFAULT_BROWSER_PREFERENCES.audioCustomized,
  };
}
