"use client";

import { useCallback, useSyncExternalStore } from "react";

const serverSnapshot = () => undefined;

/** Undefined during SSR and hydration, null when the device has no value. */
export function useLocalStorageValue(key: string): string | null | undefined {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const notify = (event: StorageEvent) => {
        if (event.key === key || event.key === null) onChange();
      };
      window.addEventListener("storage", notify);
      return () => window.removeEventListener("storage", notify);
    },
    [key]
  );

  const snapshot = useCallback(() => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }, [key]);

  return useSyncExternalStore<string | null | undefined>(subscribe, snapshot, serverSnapshot);
}
