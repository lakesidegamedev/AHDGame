"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { PageAlertDrawer } from "./PageAlertDrawer";
import { WorldNavBadge } from "./WorldNavBadge";
import { useRefetchNav } from "@/contexts/AuthDataContext";

import { pageAlertCounter } from "@/lib/navigation/pageAlertCounts";
import type { PageAlert } from "@/lib/notifications/pageAlerts";

const Counts = createContext(pageAlertCounter([]));

export function PageAlertBadge({
  hrefs,
  placement,
}: {
  hrefs: readonly (string | undefined)[];
  placement?: "row" | "tab";
}) {
  const count = useContext(Counts);
  return <WorldNavBadge count={count(hrefs)} placement={placement} />;
}

export function PageAlerts({
  children,
  enabled,
  pathname,
  corporationId,
}: {
  children: ReactNode;
  enabled: boolean;
  pathname: string;
  corporationId: number | null;
}) {
  const [alerts, setAlerts] = useState<PageAlert[]>([]);
  const refreshNav = useRefetchNav();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let inFlight = false;
    let refreshRequested = false;
    async function refresh() {
      if (inFlight || controller.signal.aborted || document.hidden) return;
      inFlight = true;
      try {
        const response = await fetch("/api/notifications/page-alerts", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok || controller.signal.aborted) return;
        const data = await response.json();
        if (!controller.signal.aborted && !refreshRequested) setAlerts(data.alerts);
      } catch {
        // A later poll retries when the client reconnects.
      } finally {
        inFlight = false;
        if (refreshRequested) {
          refreshRequested = false;
          void refresh();
        }
      }
    }
    function onAlertsChanged() {
      if (inFlight) {
        refreshRequested = true;
      } else {
        void refresh();
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("ahd:page-alerts-changed", onAlertsChanged);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("ahd:page-alerts-changed", onAlertsChanged);
    };
  }, [enabled]);

  const counts = useMemo(
    () =>
      pageAlertCounter(alerts, corporationId != null ? `/corporation/${corporationId}` : undefined),
    [alerts, corporationId]
  );

  function cleared(ids: string[]) {
    const removed = new Set(ids);
    setAlerts((current) => current.filter((alert) => !removed.has(alert.id)));
    window.dispatchEvent(new Event("ahd:page-alerts-changed"));
    refreshNav();
  }
  return (
    <Counts.Provider value={counts}>
      {children}
      {enabled && (
        <PageAlertDrawer key={pathname} alerts={alerts} pathname={pathname} onCleared={cleared} />
      )}
    </Counts.Provider>
  );
}
