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
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { WorldNavBadge } from "./WorldNavBadge";
import { BULK_READ_MAX_IDS } from "@/lib/inbox/bulkRead";
import { useRefetchNav } from "@/contexts/AuthDataContext";

import { COUNTRY_NAV_LABELS } from "@/lib/country/countryNavLabels";
import { RelativeTime } from "@/components/time/LocalTime";
import { categoryOf } from "@/lib/inbox/categories";
import { CATEGORY_VISUALS } from "@/app/notifications/inbox/inboxVisuals";
import type { PageAlert } from "@/lib/notifications/pageAlerts";

const Counts = createContext<ReadonlyMap<string, number>>(new Map());

export function PageAlertBadge({ hrefs }: { hrefs: readonly (string | undefined)[] }) {
  const counts = useContext(Counts);
  let count = 0;
  for (const href of new Set(hrefs)) {
    if (href) count += counts.get(href) ?? 0;
  }
  return <WorldNavBadge count={count} />;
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

  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const alert of alerts) result.set(alert.page, (result.get(alert.page) ?? 0) + 1);
    if (corporationId != null)
      result.set("/api/corporations/mine", result.get(`/corporation/${corporationId}`) ?? 0);
    return result;
  }, [alerts, corporationId]);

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
        <PageAlertList
          key={pathname}
          alerts={alerts.filter((alert) => alert.page === pathname)}
          onCleared={cleared}
        />
      )}
    </Counts.Provider>
  );
}

export function PageAlertList({
  alerts,
  onCleared,
}: {
  alerts: PageAlert[];
  onCleared: (ids: string[]) => void;
}) {
  const t = useTranslations("nav.pageAlerts");
  const typeLabel = useTranslations("settings.notifications.types");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selection = alerts.filter((alert) => selected.has(alert.id));
  const [closed, setClosed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const page = alerts[0]?.page;
  const country = Object.values(COUNTRY_NAV_LABELS).find(
    (labels) => labels.legislaturePath === page || labels.executivePath === page
  );
  const place = country
    ? page === country.legislaturePath
      ? country.legislatureName
      : country.executiveLabel
    : page?.startsWith("/corporation/")
      ? t("company")
      : undefined;
  async function clear() {
    const rows = selection.length ? selection : alerts;
    setSaving(true);
    setFailed(false);
    try {
      for (let offset = 0; offset < rows.length; offset += BULK_READ_MAX_IDS) {
        const ids = rows.slice(offset, offset + BULK_READ_MAX_IDS).map((alert) => alert.id);
        const response = await fetch("/api/notifications/page-alerts", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids, page }),
        });
        if (!response.ok) throw new Error();
        onCleared(ids);
      }
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open={!closed && alerts.length > 0}
      title={place ? t("place", { place }) : t("title")}
      onClose={() => setClosed(true)}
      maxWidthClass="max-w-xl"
      bodyClassName="p-0"
      variant="panel"
    >
      <div className="flex items-center justify-between gap-2 border-b border-card-border bg-card px-5 py-2.5 text-body-sm">
        <span className="font-semibold text-foreground" aria-live="polite">
          {selection.length
            ? t("selected", { count: selection.length })
            : t("unread", { count: alerts.length })}
        </span>
        <button
          type="button"
          className="text-muted hover:text-foreground hover:underline"
          onClick={() =>
            setSelected(
              selection.length === alerts.length
                ? new Set()
                : new Set(alerts.map((alert) => alert.id))
            )
          }
        >
          {selection.length === alerts.length ? t("deselect") : t("selectAll")}
        </button>
      </div>
      <ul className="divide-y divide-card-border">
        {alerts.map((alert) => {
          const visual = CATEGORY_VISUALS[categoryOf(alert.type)];
          return (
            <li
              key={alert.id}
              className={`relative flex items-start gap-3 px-5 py-3.5 ${selected.has(alert.id) ? "bg-primary/10" : "hover:bg-card"}`}
            >
              <span
                className={`absolute inset-y-3.5 left-0 w-0.5 rounded-r ${visual.bar}`}
                aria-hidden="true"
              />
              <label className="inline-flex min-h-9 items-center">
                <input
                  type="checkbox"
                  className="h-4 w-4 cursor-pointer accent-primary"
                  aria-label={t("select", { title: alert.title })}
                  checked={selected.has(alert.id)}
                  onChange={(event) => {
                    const next = new Set(selected);
                    if (event.target.checked) next.add(alert.id);
                    else next.delete(alert.id);
                    setSelected(next);
                  }}
                />
              </label>
              <Link
                href={alert.href}
                onClick={() => setClosed(true)}
                className="group min-w-0 flex-1 rounded-sm focus-visible:outline-2 focus-visible:outline-primary"
              >
                <span className="flex items-baseline justify-between gap-3 text-body-sm">
                  <span className={`font-medium ${visual.text}`}>{typeLabel(alert.type)}</span>
                  {alert.createdAt && (
                    <RelativeTime className="shrink-0 text-muted" value={alert.createdAt} />
                  )}
                </span>
                <span className="mt-1 block text-body font-semibold text-foreground group-hover:underline">
                  {alert.title}
                </span>
                <span className="mt-1 block whitespace-pre-line text-body-sm leading-relaxed text-muted">
                  {alert.message}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {failed && (
        <p role="alert" className="px-5 py-2 text-body-sm text-error">
          {t("error")}
        </p>
      )}
      <div className="flex items-center justify-end gap-2 border-t border-card-border bg-card px-5 py-3">
        <Button size="sm" variant="ghost" onClick={() => setClosed(true)}>
          {t("later")}
        </Button>
        <Button size="sm" onClick={clear} disabled={saving}>
          {selection.length
            ? t("clearSelected", { count: selection.length })
            : t("clear", { count: alerts.length })}
        </Button>
      </div>
    </Modal>
  );
}
