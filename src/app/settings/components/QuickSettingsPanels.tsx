"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { setLocale } from "@/i18n/setLocaleAction";
import { LOCALE_LABELS, SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import {
  Check,
  Clock3,
  Contrast,
  Database,
  Download,
  Gauge,
  Globe2,
  Languages,
  Pause,
  RotateCcw,
  SlidersHorizontal,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Slider } from "@/components/ui/Slider";
import { useBrowserPreferences } from "@/contexts/BrowserPreferencesContext";
import { useTheme } from "@/contexts/ThemeContext";
import { parseBrowserPreferences } from "@/lib/browserPreferences";
import { SettingsSwitch } from "./SettingsSwitch";
export {
  SettingsSwitch,
  SETTINGS_SWITCH_THUMB_OFF,
  SETTINGS_SWITCH_THUMB_ON,
} from "./SettingsSwitch";
import { NotificationPreferencesPanel } from "./NotificationPreferencesPanel";
import { fetchJson } from "@/lib/observability/fetchJson";

interface CountryChoice {
  code: string;
  name: string;
}

function Row({
  icon,
  title,
  description,
  control,
}: {
  icon?: React.ReactNode;
  title: string;
  description: string;
  control?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="flex min-w-0 items-start gap-3">
        {icon && <span className="mt-0.5 shrink-0 text-muted">{icon}</span>}
        <div className="min-w-0">
          <p className="text-body font-medium text-foreground">{title}</p>
          <p className="mt-0.5 text-body-sm text-muted">{description}</p>
        </div>
      </div>
      {control && <div className="shrink-0">{control}</div>}
    </div>
  );
}

function Toggle(props: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return <SettingsSwitch {...props} />;
}

export function GameQuickSettings({
  countries,
  singleplayer = false,
}: {
  countries: CountryChoice[];
  singleplayer?: boolean;
}) {
  const t = useTranslations("settings");
  const [turnMinutes, setTurnMinutes] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetch("/api/game/config", { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((config) => {
          if (typeof config?.turnLengthMinutes === "number") {
            setTurnMinutes(config.turnLengthMinutes);
          }
        }),
    ]).catch(() => {});
    return () => controller.abort();
  }, []);

  const oneCountry = countries.length === 1 ? countries[0] : null;

  return (
    <div className="space-y-4">
      <div className="divide-y divide-card-border overflow-hidden rounded-xl border border-card-border bg-card">
        {oneCountry ? (
          <Row
            icon={<Globe2 className="h-4 w-4" />}
            title={t("quick.game.defaultCountry")}
            description={t("quick.game.onlyActiveCountry", {
              name: oneCountry.name,
              code: oneCountry.code,
            })}
            control={
              <span className="rounded-md border border-card-border bg-card-elevated px-2 py-0.5 font-mono text-body-sm font-medium text-foreground">
                {oneCountry.code}
              </span>
            }
          />
        ) : (
          <Row
            icon={<Globe2 className="h-4 w-4" />}
            title={t("quick.game.activeCountry")}
            description={
              countries.length > 0
                ? countries.map((country) => country.name).join(", ")
                : t("quick.game.createToEstablish")
            }
          />
        )}
        <Row
          icon={<Clock3 className="h-4 w-4" />}
          title={t("quick.game.turnSpeed")}
          description={
            singleplayer
              ? t("quick.game.localTurns")
              : turnMinutes
                ? t("quick.game.turnsEvery", { minutes: turnMinutes })
                : t("quick.game.readingCadence")
          }
          control={
            <span className="inline-flex items-center gap-1 rounded-md border border-card-border bg-card-elevated px-2 py-0.5 text-body-sm text-muted">
              <Gauge className="h-3 w-3" />
              {singleplayer ? t("quick.game.playerControlled") : t("quick.game.worldControlled")}
            </span>
          }
        />
      </div>
      <NotificationPreferencesPanel />
    </div>
  );
}

export function InterfaceQuickSettings() {
  const t = useTranslations("settings");
  const { preferences, updatePreferences } = useBrowserPreferences();
  const activeLocale = useLocale();
  const router = useRouter();
  const [languagePending, setLanguagePending] = useState(false);

  const changeLanguage = async (locale: Locale) => {
    if (locale === activeLocale) return;
    setLanguagePending(true);
    try {
      await setLocale(locale);
      router.refresh();
    } finally {
      setLanguagePending(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="divide-y divide-card-border overflow-hidden rounded-xl border border-card-border bg-card">
        <Row
          icon={<Pause className="h-4 w-4" />}
          title={t("quick.interface.reducedMotion")}
          description={t("quick.interface.reducedMotionHint")}
          control={
            <Toggle
              checked={preferences.reducedMotion}
              onChange={(reducedMotion) => updatePreferences({ reducedMotion })}
              label={t("quick.interface.reducedMotion")}
            />
          }
        />
        <Row
          icon={<Contrast className="h-4 w-4" />}
          title={t("quick.interface.highContrast")}
          description={t("quick.interface.highContrastHint")}
          control={
            <Toggle
              checked={preferences.highContrast}
              onChange={(highContrast) => updatePreferences({ highContrast })}
              label={t("quick.interface.highContrast")}
            />
          }
        />
        <Row
          icon={<Languages className="h-4 w-4" />}
          title={t("quick.interface.language")}
          description={t("quick.interface.languageHint")}
          control={
            <select
              aria-label={t("quick.interface.language")}
              value={activeLocale}
              disabled={languagePending}
              onChange={(event) => void changeLanguage(event.target.value as Locale)}
              className="h-9 min-w-[160px] rounded-lg border border-card-border bg-background px-3 text-body-sm text-foreground disabled:cursor-not-allowed disabled:opacity-80"
            >
              {SUPPORTED_LOCALES.map((locale) => (
                <option key={locale} value={locale}>
                  {LOCALE_LABELS[locale]}
                </option>
              ))}
            </select>
          }
        />
      </div>
      <p className="text-body-sm text-muted">{t("quick.interface.currencyNote")}</p>
    </div>
  );
}

export function AudioQuickSettings() {
  const t = useTranslations("settings");
  const { preferences, updatePreferences } = useBrowserPreferences();

  return (
    <div className="divide-y divide-card-border overflow-hidden rounded-xl border border-card-border bg-card">
      <Row
        icon={
          preferences.gameSounds ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />
        }
        title={t("quick.audio.gameSounds")}
        description={t("quick.audio.gameSoundsHint")}
        control={
          <Toggle
            checked={preferences.gameSounds}
            onChange={(gameSounds) => updatePreferences({ gameSounds })}
            label={t("quick.audio.gameSounds")}
          />
        }
      />

      {!preferences.audioCustomized ? (
        <div className="px-5 py-3">
          <button
            type="button"
            onClick={() => updatePreferences({ audioCustomized: true })}
            className="inline-flex items-center gap-1.5 text-body-sm font-medium text-primary hover:underline"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {t("quick.audio.customize")}
          </button>
        </div>
      ) : (
        <>
          <div className="px-5 py-4">
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <label htmlFor="master-volume" className="text-body font-medium text-foreground">
                {t("quick.audio.masterVolume")}
              </label>
              <span className="font-mono text-body-sm text-muted">{preferences.masterVolume}%</span>
            </div>
            <Slider
              id="master-volume"
              min={0}
              max={100}
              value={preferences.masterVolume}
              disabled={!preferences.gameSounds}
              onChange={(event) =>
                updatePreferences({ masterVolume: Number(event.currentTarget.value) })
              }
              aria-label={t("quick.audio.masterVolume")}
            />
          </div>
          <Row
            title={t("quick.audio.eventSounds")}
            description={t("quick.audio.eventSoundsHint")}
            control={
              <Toggle
                checked={preferences.eventSounds}
                onChange={(eventSounds) => updatePreferences({ eventSounds })}
                label={t("quick.audio.eventSounds")}
                disabled={!preferences.gameSounds}
              />
            }
          />
          <p
            className="flex items-center gap-1.5 px-5 py-2.5 text-body-sm text-muted"
            aria-live="polite"
          >
            <Check className="h-3.5 w-3.5 text-success" />
            {t("quick.audio.savedOnDevice")}
          </p>
        </>
      )}
    </div>
  );
}

const VALID_THEMES = new Set([
  "light",
  "default",
  "oled",
  "usa",
  "pastel",
  "dark-pastel",
  "retro",
  "solarized",
  "cloakroom",
  "broadsheet",
  "coldwar",
]);
const VALID_STATUS_BAR_LAYOUTS = new Set(["standard", "corp", "elections", "full", "minimal"]);

export function DataQuickSettings() {
  const t = useTranslations("settings");
  const { preferences, replacePreferences, resetPreferences } = useBrowserPreferences();
  const { theme, setTheme } = useTheme();
  const inputRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string | null>(null);

  const exportPreferences = () => {
    const savedStatusBarLayout = window.localStorage.getItem("statusBarLayout");
    const payload = {
      format: "ahd-device-settings",
      version: 1,
      exportedAt: new Date().toISOString(),
      preferences,
      theme,
      statusBarLayout:
        savedStatusBarLayout && VALID_STATUS_BAR_LAYOUTS.has(savedStatusBarLayout)
          ? savedStatusBarLayout
          : "standard",
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" })
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ahd-device-settings-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setMessage("quick.data.exported");
  };

  const importPreferences = async (file: File | undefined) => {
    if (!file) return;
    try {
      const imported = JSON.parse(await file.text()) as Record<string, unknown>;
      if (
        imported.statusBarLayout !== undefined &&
        (typeof imported.statusBarLayout !== "string" ||
          !VALID_STATUS_BAR_LAYOUTS.has(imported.statusBarLayout))
      ) {
        throw new Error("invalid status bar layout");
      }
      replacePreferences(parseBrowserPreferences(imported.preferences ?? imported));
      if (typeof imported.theme === "string" && VALID_THEMES.has(imported.theme)) {
        setTheme(imported.theme as Parameters<typeof setTheme>[0]);
      }
      if (typeof imported.statusBarLayout === "string") {
        window.localStorage.setItem("statusBarLayout", imported.statusBarLayout);
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "statusBarLayout",
            newValue: imported.statusBarLayout,
          })
        );
        void fetchJson("/api/settings/status-bar", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ layout: imported.statusBarLayout }),
          feature: "settings-device-import-status-bar",
        }).catch(() => {
          setMessage("quick.data.importSyncFailed");
        });
      }
      setMessage("quick.data.imported");
    } catch {
      setMessage("quick.data.invalidFile");
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const clearCachedData = async () => {
    if ("caches" in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    }
    window.sessionStorage.clear();
    setMessage("quick.data.cacheCleared");
  };

  return (
    <div>
      <div className="divide-y divide-card-border overflow-hidden rounded-xl border border-card-border bg-card">
        <Row
          icon={<Download className="h-4 w-4" />}
          title={t("quick.data.exportTitle")}
          description={t("quick.data.exportHint")}
          control={
            <button
              type="button"
              onClick={exportPreferences}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-card-border bg-card-elevated px-3.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              <Download className="h-3.5 w-3.5" />
              {t("quick.data.export")}
            </button>
          }
        />
        <Row
          icon={<Upload className="h-4 w-4" />}
          title={t("quick.data.importTitle")}
          description={t("quick.data.importHint")}
          control={
            <>
              <input
                ref={inputRef}
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(event) => void importPreferences(event.currentTarget.files?.[0])}
              />
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-card-border bg-background px-3.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
              >
                <Upload className="h-3.5 w-3.5" />
                {t("quick.data.chooseFile")}
              </button>
            </>
          }
        />
        <Row
          icon={<Database className="h-4 w-4" />}
          title={t("quick.data.cacheTitle")}
          description={t("quick.data.cacheHint")}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void clearCachedData()}
                className="inline-flex h-9 items-center rounded-lg border border-card-border bg-background px-3.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
              >
                {t("quick.data.clearCache")}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetPreferences();
                  setMessage("quick.data.resetDone");
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-body-sm font-medium text-muted transition-colors hover:text-foreground"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t("quick.data.resetPreferences")}
              </button>
            </div>
          }
        />
      </div>
      {message && (
        <p
          className="mt-2.5 flex items-center gap-1.5 text-body-sm text-success"
          aria-live="polite"
        >
          <Check className="h-3.5 w-3.5" />
          {t(message)}
        </p>
      )}
    </div>
  );
}
