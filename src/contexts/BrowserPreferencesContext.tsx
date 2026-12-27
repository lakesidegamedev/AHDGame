"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocalStorageValue } from "@/hooks/useLocalStorageValue";
import {
  BROWSER_PREFERENCES_STORAGE_KEY,
  DEFAULT_BROWSER_PREFERENCES,
  LOW_RAM_CHANGE_EVENT,
  isLowRamDevice,
  parseBrowserPreferences,
  type BrowserPreferences,
} from "@/lib/browserPreferences";

interface BrowserPreferencesContextValue {
  preferences: BrowserPreferences;
  lowRam: boolean;
  updatePreferences: (updates: Partial<BrowserPreferences>) => void;
  replacePreferences: (preferences: BrowserPreferences) => void;
  resetPreferences: () => void;
}

const BrowserPreferencesContext = createContext<BrowserPreferencesContextValue | null>(null);

function applyPreferences(preferences: BrowserPreferences): boolean {
  const lowRam = isLowRamDevice(preferences.lowRamMode);
  const nextLowRam = lowRam ? "true" : "false";
  const prevLowRam = document.documentElement.dataset.lowRam;
  document.documentElement.dataset.reduceMotion = preferences.reducedMotion ? "true" : "false";
  document.documentElement.dataset.highContrast = preferences.highContrast ? "true" : "false";
  document.documentElement.dataset.lowRam = nextLowRam;
  document.documentElement.lang = preferences.language;
  if (prevLowRam !== nextLowRam) {
    window.dispatchEvent(new Event(LOW_RAM_CHANGE_EVENT));
  }
  return lowRam;
}

export function BrowserPreferencesProvider({ children }: { children: ReactNode }) {
  const stored = useLocalStorageValue(BROWSER_PREFERENCES_STORAGE_KEY);
  const [local, setLocal] = useState<BrowserPreferences | null>(null);
  const latestLocal = useRef<BrowserPreferences | null>(null);
  const preferences = useMemo(() => local ?? parseBrowserPreferences(stored), [local, stored]);

  useEffect(() => {
    if (stored !== undefined) applyPreferences(preferences);
  }, [preferences, stored]);

  const replacePreferences = useCallback((next: BrowserPreferences) => {
    const safe = parseBrowserPreferences(next);
    latestLocal.current = safe;
    setLocal(safe);
    applyPreferences(safe);
    window.localStorage.setItem(BROWSER_PREFERENCES_STORAGE_KEY, JSON.stringify(safe));
  }, []);

  const updatePreferences = useCallback(
    (updates: Partial<BrowserPreferences>) => {
      replacePreferences({ ...(latestLocal.current ?? preferences), ...updates });
    },
    [preferences, replacePreferences]
  );

  const resetPreferences = useCallback(() => {
    replacePreferences(DEFAULT_BROWSER_PREFERENCES);
  }, [replacePreferences]);

  const lowRam = useMemo(
    () => (stored !== undefined || local !== null ? isLowRamDevice(preferences.lowRamMode) : false),
    [local, preferences.lowRamMode, stored]
  );

  const value = useMemo(
    () => ({ preferences, lowRam, updatePreferences, replacePreferences, resetPreferences }),
    [preferences, lowRam, replacePreferences, resetPreferences, updatePreferences]
  );

  return (
    <BrowserPreferencesContext.Provider value={value}>
      {children}
    </BrowserPreferencesContext.Provider>
  );
}

export function useBrowserPreferences() {
  const context = useContext(BrowserPreferencesContext);
  if (!context) {
    return {
      preferences: DEFAULT_BROWSER_PREFERENCES,
      lowRam: false,
      updatePreferences: () => {},
      replacePreferences: () => {},
      resetPreferences: () => {},
    };
  }
  return context;
}
