"use client";

/**
 * Page-wide dismissible banner for global crisis alerts (currently mass-
 * cascade events). Self-fetches from `/api/global-alerts/active` on mount
 * and re-polls on a slow interval. Mounted near layout root so it surfaces
 * regardless of which page the user is on.
 *
 * Each user's dismissals are tracked server-side, so dismissing on one
 * device removes the alert across sessions.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSignedIn } from "@/contexts/AuthDataContext";
import type { GlobalAlertClientDto } from "@/lib/globalAlerts/loadActiveGlobalAlerts";

type AlertItem = GlobalAlertClientDto;

const POLL_INTERVAL_MS = 60_000; // 1 minute

export function MassCrashAlertBanner({
  initialAlerts,
}: {
  initialAlerts?: AlertItem[];
} = {}) {
  const [alerts, setAlerts] = useState<AlertItem[]>(initialAlerts ?? []);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const lastLoadedAtRef = useRef<number>(0);
  // Alerts are per user; a signed-out visitor would only collect 401s.
  const signedIn = useSignedIn();

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    async function load() {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/global-alerts/active");
        if (!res.ok) return;
        const body = (await res.json()) as { alerts: AlertItem[] };
        lastLoadedAtRef.current = Date.now();
        if (!cancelled) setAlerts(body.alerts);
      } catch {
        // ignore - banner is best-effort
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastLoadedAtRef.current < POLL_INTERVAL_MS) return;
      void load();
    };
    if (initialAlerts !== undefined && lastLoadedAtRef.current === 0) {
      lastLoadedAtRef.current = Date.now();
    }
    if (lastLoadedAtRef.current === 0 || Date.now() - lastLoadedAtRef.current >= POLL_INTERVAL_MS) {
      void load();
    }
    const handle = setInterval(load, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(handle);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [signedIn, initialAlerts]);

  if (alerts.length === 0) return null;
  const top = alerts[0];

  async function dismiss(id: string) {
    setDismissing(id);
    try {
      await fetch(`/api/global-alerts/${id}/dismiss`, { method: "POST" });
      setAlerts((prev) => prev.filter((a) => a.id !== id));
    } finally {
      setDismissing(null);
    }
  }

  return (
    <div className="border-b border-rose-700 bg-rose-600 text-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-2">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-white/20 text-body font-bold">
            !
          </span>
          <p className="text-body">
            <span className="font-semibold">Systemic crisis alert — {top.countryCode}:</span>{" "}
            {top.insolventCorpCount} corporations insolvent in a single sovereign-default cascade.{" "}
            <Link href="/international/imf" className="underline hover:no-underline">
              View IMF response
            </Link>
            {alerts.length > 1 ? (
              <span className="ml-2 text-white/80">(+{alerts.length - 1} more)</span>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void dismiss(top.id)}
          disabled={dismissing === top.id}
          className="rounded bg-white/15 px-2 py-1 text-body-sm font-medium hover:bg-white/25 disabled:opacity-50"
          aria-label="Dismiss alert"
        >
          {dismissing === top.id ? "Dismissing…" : "Dismiss"}
        </button>
      </div>
    </div>
  );
}
