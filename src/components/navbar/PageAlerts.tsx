"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
  const version = useRef(0);
  const refreshNav = useRefetchNav();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      const request = ++version.current;
      try {
        const response = await fetch("/api/notifications/page-alerts", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const data = await response.json();
        if (!controller.signal.aborted && request === version.current) setAlerts(data.alerts);
      } catch {
        // A later poll retries when the client reconnects.
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("ahd:page-alerts-changed", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("ahd:page-alerts-changed", refresh);
    };
  }, [enabled]);

  const counts = useMemo(
    () =>
      pageAlertCounter(alerts, corporationId != null ? `/corporation/${corporationId}` : undefined),
    [alerts, corporationId]
  );

  function cleared(ids: string[]) {
    version.current++;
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
