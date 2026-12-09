"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";
import type { DirectiveAction } from "@/lib/cabinet/directives/rules";

type Item = {
  _id: string;
  status: "proposed" | "accepted" | "completed" | "cancelled";
  action: DirectiveAction;
};
type Data = { directives: Item[]; isHead: boolean; isMinister: boolean };

export function DirectivesPanel({
  countryCode,
  positionId,
  mechanics,
  regions,
  settingsRevision,
}: {
  countryCode: string;
  positionId: string;
  mechanics: CabinetPositionMechanics;
  regions: Array<{ id: string; name: string }>;
  settingsRevision?: string;
}) {
  const t = useTranslations("worldOrganizations.cabinetDirectives");
  const [data, setData] = useState<Data | null>(null);
  const [lever, setLever] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const url = `/api/country/${countryCode}/executive/cabinet/${positionId}/directives`;
  const refresh = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) setData((await res.json()) as Data);
    } catch {
      setError(true);
    }
  }, [url]);
  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [refresh, settingsRevision]);
  const options = [
    ...(mechanics.tierSetting
      ? [{ id: "tier", name: mechanics.tierSetting.name, options: mechanics.tierSetting.options }]
      : []),
    ...(mechanics.tierSettings ?? [])
      .filter((item) => item.key)
      .map((item) => ({ id: `key:${item.key}`, name: item.name, options: item.options })),
    ...(mechanics.regionalTarget
      ? [
          {
            id: "region",
            name: mechanics.regionalTarget.name,
            options: [
              { id: "__clear__", label: t("noRegion") },
              ...regions.map((region) => ({ id: region.id, label: region.name })),
            ],
          },
        ]
      : []),
  ];
  const selected = options.find((option) => option.id === lever);
  async function submit(body: unknown) {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) setError(true);
      else await refresh();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (!data) return null;
  function actionLabel(action: DirectiveAction) {
    const id = action.kind === "keyedTier" ? `key:${action.key}` : action.kind;
    const setting = options.find((option) => option.id === id);
    const label =
      setting?.options.find((option) => option.id === action.value)?.label ??
      action.value ??
      t("noRegion");
    return `${setting?.name ?? id}: ${label}`;
  }
  return (
    <section className="rounded-xl border border-card-border bg-card p-6 space-y-4">
      <h2 className="text-heading font-semibold text-foreground">{t("title")}</h2>
      <p className="text-body-sm text-muted">{t("description")}</p>
      {data.isHead && options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <select
            aria-label={t("setting")}
            value={lever}
            onChange={(event) => {
              setLever(event.target.value);
              setValue("");
            }}
            className="border border-card-border rounded bg-card p-2 text-body"
          >
            <option value="">{t("chooseSetting")}</option>
            {options.map((option) => (
              <option value={option.id} key={option.id}>
                {option.name}
              </option>
            ))}
          </select>
          <select
            aria-label={t("value")}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={!selected}
            className="border border-card-border rounded bg-card p-2 text-body"
          >
            <option value="">{t("chooseValue")}</option>
            {selected?.options.map((option) => (
              <option value={option.id} key={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || !selected || !value}
            onClick={() => {
              const action: DirectiveAction =
                lever === "tier"
                  ? { kind: "tier", value }
                  : lever === "region"
                    ? { kind: "region", value: value === "__clear__" ? null : value }
                    : { kind: "keyedTier", key: lever.slice(4), value };
              void submit({ operation: "create", requestId: crypto.randomUUID(), action });
            }}
            className="rounded bg-primary px-3 py-2 text-body text-white disabled:opacity-50"
          >
            {t("issue")}
          </button>
        </div>
      )}
      {error && <p className="text-body-sm text-error">{t("error")}</p>}
      {data.directives.length === 0 ? (
        <p className="text-body-sm text-muted">{t("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {data.directives.map((item) => (
            <li
              key={item._id}
              className="flex flex-wrap items-center justify-between gap-2 text-body"
            >
              <span>
                {actionLabel(item.action)} ({t(item.status)})
              </span>
              {data.isHead && (item.status === "proposed" || item.status === "accepted") && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submit({ operation: "cancel", id: item._id })}
                  className="rounded border border-card-border px-3 py-1 text-body-sm"
                >
                  {t("cancel")}
                </button>
              )}
              {data.isMinister && item.status === "proposed" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void submit({ operation: "accept", id: item._id })}
                  className="rounded border border-card-border px-3 py-1 text-body-sm"
                >
                  {t("accept")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
