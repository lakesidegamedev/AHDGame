"use client";

import { useCallback, useSyncExternalStore } from "react";

export type CentralBankLayoutMode = "separated" | "combined";

export const CENTRAL_BANK_LAYOUT_STORAGE_KEY = "ahd:central-bank-layout-mode";
const LAYOUT_CHANGE_EVENT = "ahd:central-bank-layout-change";
let fallbackLayout: CentralBankLayoutMode = "separated";

export function readStoredCentralBankLayout(): CentralBankLayoutMode {
  if (typeof window === "undefined") return "separated";
  try {
    return window.localStorage.getItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY) === "combined"
      ? "combined"
      : "separated";
  } catch {
    return fallbackLayout;
  }
}

export function writeStoredCentralBankLayout(mode: CentralBankLayoutMode): void {
  fallbackLayout = mode;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CENTRAL_BANK_LAYOUT_STORAGE_KEY, mode);
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts.
  }
  window.dispatchEvent(new Event(LAYOUT_CHANGE_EVENT));
}

function subscribeToCentralBankLayout(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CENTRAL_BANK_LAYOUT_STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(LAYOUT_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(LAYOUT_CHANGE_EVENT, onStoreChange);
  };
}

function getServerCentralBankLayout(): CentralBankLayoutMode {
  return "separated";
}

/**
 * Map a deep-linked central bank tab slug to its matching section anchor
 * when the viewer is using the combined all-tools desk.
 */
export function combinedSectionIdForTab(tab: string | null): string | null {
  switch (tab) {
    case "committee":
      return "cb-section-policy";
    case "money-supply":
      return "cb-section-money";
    case "fx-balance":
    case "balance-sheet":
    case "intervention":
      return "cb-section-fx";
    case "supervision":
    case "reserves":
    case "insurance":
      return "cb-section-supervision";
    default:
      return null;
  }
}

/**
 * Per-user layout preference for the central bank workspace: separated tabs
 * (default) or a combined single-page command desk with all policy tools.
 */
export function useCentralBankLayoutMode(): [
  CentralBankLayoutMode,
  (mode: CentralBankLayoutMode) => void,
] {
  const layoutMode = useSyncExternalStore(
    subscribeToCentralBankLayout,
    readStoredCentralBankLayout,
    getServerCentralBankLayout
  );

  const setLayoutMode = useCallback((next: CentralBankLayoutMode) => {
    writeStoredCentralBankLayout(next);
  }, []);

  return [layoutMode, setLayoutMode];
}
