"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { NOTIFICATION_TYPES, type NotificationType } from "@/lib/db/types/notifications";
import { LocalTime } from "@/components/time/LocalTime";
import { categoryOf, type InboxCategory } from "@/lib/inbox/categories";
import { deliveryOf } from "@/lib/inbox/delivery";
import { SettingsSwitch } from "./SettingsSwitch";

const GROUP_ORDER: InboxCategory[] = [
  "crisis",
  "legislation",
  "election",
  "party",
  "standing",
  "treasury",
  "system",
];

interface Preferences {
  mutePageAlerts?: boolean;
  muteMail?: boolean;
  mutedTypes: NotificationType[];
  snoozedTypes: { type: NotificationType; until: string }[];
}

export function NotificationPreferencesPanel() {
  const t = useTranslations("settings.notifications");
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [loadingError, setLoadingError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<"saving" | "saved" | "saveError" | null>(null);
  const [search, setSearch] = useState("");
  // About a hundred alert types: groups start folded so the page stays short,
  // and a search opens every group that has a match.
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const toggleGroup = (group: string) =>
    setOpenGroups((previous) => {
      const next = new Set(previous);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  useEffect(() => {
    const controller = new AbortController();
    setLoadingError(false);
    void fetch("/api/notifications/preferences", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("preferences unavailable");
        const data: Preferences = await response.json();
        if (!controller.signal.aborted) setPreferences(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadingError(true);
      });
    return () => controller.abort();
  }, [attempt]);

  const update = async (type: NotificationType, action: "mute" | "unmute" | "unsnooze") => {
    if (!preferences || saving) return;
    const previous = preferences;
    setSaving(true);
    setMessage("saving");
    setPreferences({
      ...preferences,
      mutedTypes:
        action === "mute"
          ? [...preferences.mutedTypes, type]
          : action === "unmute"
            ? preferences.mutedTypes.filter((value) => value !== type)
            : preferences.mutedTypes,
      snoozedTypes:
        action === "unmute"
          ? preferences.snoozedTypes
          : preferences.snoozedTypes.filter((value) => value.type !== type),
    });
    try {
      const response = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, action }),
      });
      if (!response.ok) throw new Error("preference rejected");
      setPreferences(await response.json());
      window.dispatchEvent(new Event("ahd:page-alerts-changed"));
      setMessage("saved");
    } catch {
      setPreferences(previous);
      setMessage("saveError");
    } finally {
      setSaving(false);
    }
  };

  // Mute or unmute a whole group at once, so the switches are not the only lever.
  const updateMany = async (types: NotificationType[], action: "mute" | "unmute") => {
    if (!preferences || saving || types.length === 0) return;
    const previous = preferences;
    setSaving(true);
    setMessage("saving");
    try {
      let latest: Preferences = preferences;
      for (const type of types) {
        const response = await fetch("/api/notifications/preferences", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type, action }),
        });
        if (!response.ok) throw new Error("preference rejected");
        latest = await response.json();
      }
      setPreferences(latest);
      window.dispatchEvent(new Event("ahd:page-alerts-changed"));
      setMessage("saved");
    } catch {
      setPreferences(previous);
      setMessage("saveError");
    } finally {
      setSaving(false);
    }
  };

  const updateChannel = async (action: "mail" | "pageAlerts", enabled: boolean) => {
    if (!preferences || saving) return;
    const previous = preferences;
    setSaving(true);
    setMessage("saving");
    setPreferences({
      ...preferences,
      [action === "mail" ? "muteMail" : "mutePageAlerts"]: !enabled,
    });
    try {
      const response = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, muted: !enabled }),
      });
      if (!response.ok) throw new Error("preference rejected");
      setPreferences(await response.json());
      window.dispatchEvent(new Event("ahd:page-alerts-changed"));
      setMessage("saved");
    } catch {
      setPreferences(previous);
      setMessage("saveError");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-xl border border-card-border bg-card">
      <div className="border-b border-card-border px-5 py-4">
        <h3 className="text-body-lg font-semibold text-foreground">{t("title")}</h3>
        <p className="mt-0.5 text-body-sm text-muted">{t("description")}</p>
        <p className="mt-1 text-body-sm text-muted">{t("turnStatusHint")}</p>
      </div>
      <div className="px-5 py-4">
        {loadingError ? (
          <p role="alert" className="text-body-sm text-error">
            {t("loadError")}{" "}
            <button
              type="button"
              className="underline"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {t("retry")}
            </button>
          </p>
        ) : !preferences ? (
          <p role="status" className="text-body-sm text-muted">
            {t("loading")}
          </p>
        ) : (
          <>
            <div className="divide-y divide-card-border">
              <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
                <div>
                  <p className="text-body font-medium text-foreground">{t("mail")}</p>
                  <p className="text-body-sm text-muted">{t("mailHint")}</p>
                </div>
                <SettingsSwitch
                  label={t("mail")}
                  checked={!preferences.muteMail}
                  disabled={saving}
                  onChange={(enabled) => void updateChannel("mail", enabled)}
                />
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <div>
                  <p className="text-body font-medium text-foreground">{t("pageAlerts")}</p>
                  <p className="text-body-sm text-muted">{t("pageAlertsHint")}</p>
                </div>
                <SettingsSwitch
                  label={t("pageAlerts")}
                  checked={!preferences.mutePageAlerts}
                  disabled={saving}
                  onChange={(enabled) => void updateChannel("pageAlerts", enabled)}
                />
              </div>
            </div>
            <input
              aria-label={t("search")}
              placeholder={t("search")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="my-3 h-9 w-full rounded-lg border border-card-border bg-background px-3 text-body-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            />
            <div>
              {(() => {
                const query = search.trim().toLowerCase();
                // Keep this legacy type readable in the inbox API and saved preferences.
                // The turn engine only publishes live status updates.
                const visible = NOTIFICATION_TYPES.filter(
                  (type) =>
                    type !== "turn_advance" && t(`types.${type}`).toLowerCase().includes(query)
                );
                if (visible.length === 0)
                  return <p className="py-3 text-body text-muted">{t("noMatch")}</p>;
                // Grouped like the inbox chips so a player can find "elections"
                // without reading 140 rows, with the alerts that also reach the
                // phone marked.
                return GROUP_ORDER.map((group) => {
                  const rows = visible.filter((type) => categoryOf(type) === group);
                  if (rows.length === 0) return null;
                  const open = query.length > 0 || openGroups.has(group);
                  const onCount = rows.filter(
                    (type) => !preferences.mutedTypes.includes(type)
                  ).length;
                  return (
                    <section key={group} aria-labelledby={`notification-group-${group}`}>
                      <h4
                        id={`notification-group-${group}`}
                        className="border-b border-card-border"
                      >
                        <button
                          type="button"
                          onClick={() => toggleGroup(group)}
                          aria-expanded={open}
                          className="flex w-full items-center justify-between gap-3 py-2.5 text-left text-body font-semibold text-foreground"
                        >
                          <span>{t(`groups.${group}`)}</span>
                          <span className="flex items-center gap-2 text-body-sm font-normal text-muted">
                            {t("groupOnCount", { on: onCount, total: rows.length })}
                            <span aria-hidden>{open ? "▾" : "▸"}</span>
                          </span>
                        </button>
                      </h4>
                      {open && (
                        <>
                          <div className="flex justify-end gap-2 py-2 text-body-sm">
                            <button
                              type="button"
                              disabled={saving || onCount === rows.length}
                              onClick={() =>
                                void updateMany(
                                  rows.filter((type) => preferences.mutedTypes.includes(type)),
                                  "unmute"
                                )
                              }
                              className="rounded-md border border-card-border px-2 py-1 text-muted hover:text-foreground disabled:opacity-40"
                            >
                              {t("groupAllOn")}
                            </button>
                            <button
                              type="button"
                              disabled={saving || onCount === 0}
                              onClick={() =>
                                void updateMany(
                                  rows.filter((type) => !preferences.mutedTypes.includes(type)),
                                  "mute"
                                )
                              }
                              className="rounded-md border border-card-border px-2 py-1 text-muted hover:text-foreground disabled:opacity-40"
                            >
                              {t("groupAllOff")}
                            </button>
                          </div>
                          <div className="grid gap-x-6 md:grid-cols-2">
                            {rows.map((type) => {
                              const snooze = preferences.snoozedTypes.find(
                                (entry) =>
                                  entry.type === type && Date.parse(entry.until) > Date.now()
                              );
                              return (
                                <div
                                  key={type}
                                  className="flex items-center justify-between gap-3 border-b border-card-border py-2"
                                >
                                  <div>
                                    <p className="text-body">{t(`types.${type}`)}</p>
                                    {deliveryOf(type) === "push" && (
                                      <p className="text-body-sm text-primary">{t("pushTag")}</p>
                                    )}
                                    {snooze && (
                                      <>
                                        <p className="text-body-sm text-muted">
                                          {t.rich("snoozed", {
                                            time: () => <LocalTime value={snooze.until} />,
                                          })}
                                        </p>
                                        <button
                                          type="button"
                                          disabled={saving}
                                          className="text-body-sm text-primary"
                                          onClick={() => void update(type, "unsnooze")}
                                        >
                                          {t("resume", { name: t(`types.${type}`) })}
                                        </button>
                                      </>
                                    )}
                                  </div>
                                  <SettingsSwitch
                                    label={t(`types.${type}`)}
                                    checked={!preferences.mutedTypes.includes(type)}
                                    disabled={saving}
                                    onChange={(enabled) =>
                                      void update(type, enabled ? "unmute" : "mute")
                                    }
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </section>
                  );
                });
              })()}
            </div>
            <p className="mt-2 text-body-sm" role="status">
              {message ? t(message) : ""}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
