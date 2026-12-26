"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { CONSENT_EVENT, CONSENT_RESET_EVENT, getStoredConsent } from "@/components/CookieConsent";

function subscribeConsent(callback: () => void): () => void {
  window.addEventListener(CONSENT_EVENT, callback);
  window.addEventListener(CONSENT_RESET_EVENT, callback);
  return () => {
    window.removeEventListener(CONSENT_EVENT, callback);
    window.removeEventListener(CONSENT_RESET_EVENT, callback);
  };
}

function getConsentSnapshot(): boolean {
  return getStoredConsent() === "accepted";
}

function getServerConsentSnapshot(): boolean {
  return false;
}

/**
 * Delays loading survey/PostHog modules until the user has accepted cookie
 * consent and the browser reaches idle (or a short fallback timeout).
 */
export function useSurveyProbeReady(active: boolean): boolean {
  const consentAccepted = useSyncExternalStore(
    subscribeConsent,
    getConsentSnapshot,
    getServerConsentSnapshot
  );
  const [idleReady, setIdleReady] = useState(false);

  useEffect(() => {
    if (!active || !consentAccepted) return;
    let cancelled = false;
    const markReady = () => {
      if (!cancelled) setIdleReady(true);
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(markReady, { timeout: 2_000 });
      return () => {
        cancelled = true;
        setIdleReady(false);
        win.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(markReady, 1_500);
    return () => {
      cancelled = true;
      setIdleReady(false);
      window.clearTimeout(timer);
    };
  }, [active, consentAccepted]);

  return active && consentAccepted && idleReady;
}
