export const AUTO_TRANSLATE_STORAGE_KEY = "ahd-auto-translate-v1";
export const AUTO_TRANSLATE_EVENT = "ahd-auto-translate-change";

export function readAutoTranslateEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = window.localStorage.getItem(AUTO_TRANSLATE_STORAGE_KEY);
    if (stored === null) return true;
    return stored !== "false";
  } catch {
    return true;
  }
}

export function setAutoTranslateEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_TRANSLATE_STORAGE_KEY, enabled ? "true" : "false");
    window.dispatchEvent(new CustomEvent(AUTO_TRANSLATE_EVENT, { detail: enabled }));
  } catch {
    // Storage may be unavailable in restricted browser contexts.
  }
}
