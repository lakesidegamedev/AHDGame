"use client";

import { useId, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, Inbox, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { RelativeTime } from "@/components/time/LocalTime";
import { notificationLabel } from "@/lib/inbox/presentation";
import { categoryOf } from "@/lib/inbox/categories";
import { CATEGORY_VISUALS } from "@/app/notifications/inbox/inboxVisuals";
import { BULK_READ_MAX_IDS } from "@/lib/inbox/bulkRead";
import type { PageAlert } from "@/lib/notifications/pageAlerts";

interface DrawerProps {
  alerts: PageAlert[];
  pathname: string;
  onCleared: (ids: string[]) => void;
}

export function PageAlertDrawer({ alerts, pathname, onCleared }: DrawerProps) {
  const router = useRouter();
  const t = useTranslations("nav.pageAlerts");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const drawerId = useId();
  if (!alerts.length) return null;

  async function update(method: "PATCH" | "DELETE", rows: PageAlert[], page?: string) {
    if (busy.current) return false;
    busy.current = true;
    setSaving(true);
    setFailed(false);
    try {
      for (let offset = 0; offset < rows.length; offset += BULK_READ_MAX_IDS) {
        const ids = rows.slice(offset, offset + BULK_READ_MAX_IDS).map((row) => row.id);
        const response = await fetch("/api/notifications/page-alerts", {
          method,
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(method === "DELETE" ? { id: ids[0], page } : { ids, page }),
        });
        if (!response.ok) throw new Error();
        onCleared(ids);
      }
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function visit(event: MouseEvent<HTMLAnchorElement>, alert: PageAlert) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      void update("PATCH", [alert], alert.page);
      return;
    }
    event.preventDefault();
    if (await update("PATCH", [alert], alert.page)) {
      setOpen(false);
      router.push(alert.href);
    }
  }

  const rows = [
    ...alerts.filter((row) => row.page === pathname),
    ...alerts.filter((row) => row.page !== pathname),
  ];
  return (
    <section aria-label={t("title")} className="border-b border-card-border bg-card">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={drawerId}
          className="flex min-h-11 w-full items-center gap-2.5 text-left text-body-sm font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-primary"
          onClick={() => setOpen((value) => !value)}
        >
          <Inbox aria-hidden="true" className="h-4 w-4 text-primary" />
          {t("title")}
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-body-sm font-semibold tabular-nums text-primary">
            {t("unread", { count: alerts.length })}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`ml-auto h-4 w-4 text-muted transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
        {open && (
          <div
            id={drawerId}
            className="mb-3 overflow-hidden rounded-lg border border-card-border bg-background"
          >
            <ul className="max-h-[min(50dvh,26rem)] divide-y divide-card-border overflow-y-auto overscroll-contain">
              {rows.map((alert) => {
                const visual = CATEGORY_VISUALS[categoryOf(alert.type)];
                return (
                  <li
                    key={alert.id}
                    className="flex items-center gap-2 px-3 py-1 hover:bg-card sm:px-4"
                  >
                    <Link
                      href={alert.href}
                      onClick={(event) => void visit(event, alert)}
                      className="group min-w-0 flex-1 rounded py-2 focus-visible:outline-2 focus-visible:outline-primary"
                    >
                      <span className="flex flex-wrap items-baseline gap-x-3 text-body-sm">
                        <span className={`font-medium ${visual.text}`}>
                          {notificationLabel(alert.type)}
                        </span>
                        {alert.createdAt && (
                          <RelativeTime className="text-muted" value={alert.createdAt} />
                        )}
                      </span>
                      <span className="block text-body font-semibold text-foreground group-hover:underline">
                        {alert.title}
                      </span>
                      <span className="block text-body-sm leading-relaxed text-muted">
                        {alert.message}
                      </span>
                    </Link>
                    <Button
                      iconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={t("delete", { title: alert.title })}
                      title={t("delete", { title: alert.title })}
                      disabled={saving}
                      onClick={() => void update("DELETE", [alert], alert.page)}
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </Button>
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center justify-end gap-3 border-t border-card-border px-3 py-2">
              {failed && (
                <p role="alert" className="mr-auto text-body-sm text-error">
                  {t("error")}
                </p>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={saving}
                onClick={() => void update("PATCH", rows)}
              >
                {t("clear")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
