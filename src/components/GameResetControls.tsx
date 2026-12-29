"use client";

import { OpenCountriesPicker } from "@/components/OpenCountriesPicker";
import type { OpenableCountry } from "@/lib/world/openCountries";
import { supportsNoStartingParties } from "@/lib/admin/startingPartiesPresets";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ResetSeedReadiness } from "@/lib/admin/resetAndBootstrapGameWorld";
import { apiErrorText } from "@/lib/errors/catalog";
import { PILL_SHAPE, pillClass } from "@/components/ui/selectedState";

const MIN_RESET_YEAR = 1953;
const MAX_RESET_YEAR = 2027;
const WEEKS_PER_YEAR = 48;

type ResetType = "reset" | "resetAndBootstrap" | "resetAndBootstrapVacant" | "fullReset";

interface ResetPreset {
  id: string;
  name: string;
  description: string;
  countries: string[];
  /** Why this era is not finished. Absent or null when it is. */
  unfinishedReason?: string | null;
  openable?: OpenableCountry[];
  openableRp?: OpenableCountry[];
}

/**
 * Start year embedded at the front of preset names, used to order the
 * selector chronologically. Names without a leading year sort last.
 */
function presetStartYear(preset: ResetPreset): number {
  const match = preset.name.match(/\b(\d{4})\b/);
  return match ? parseInt(match[1], 10) : -Infinity;
}

/**
 * Variant/condition label — the suffix after the first " - " in the preset
 * name ("2019 Start Date - No NPPs" → "No NPPs"). Falls back to the full name
 * for presets that don't follow the convention.
 */
function presetVariant(preset: ResetPreset): string {
  if (preset.id === "2027-default") return "Default Parties";
  const idx = preset.name.indexOf(" - ");
  return idx >= 0 ? preset.name.slice(idx + 3).trim() : preset.name;
}

interface ResetActionConfig {
  title: string;
  description: string;
  endpoint: string;
  body?: Record<string, unknown>;
  confirmText: string;
  warningLines: string[];
  successPrefix: string;
}

const RESET_CONFIG: Record<ResetType, ResetActionConfig> = {
  reset: {
    title: "Reset only",
    description:
      "Clears gameplay state and reapplies the selected preset only. Profiles/accounts are preserved, but no full runtime bootstrap is run.",
    endpoint: "/api/admin/reset",
    confirmText: "RESET ONLY",
    warningLines: [
      "Deletes current officials, elections, candidates, and NPPs.",
      "Retires existing characters but preserves user profiles/accounts.",
      "Reseeds the selected historical preset only.",
    ],
    successPrefix: "Reset completed",
  },
  resetAndBootstrap: {
    title: "Reset + historical bootstrap",
    description:
      "Clears gameplay state, then rebuilds the full runtime world into a historical occupied setup.",
    endpoint: "/api/admin/reset",
    body: { bootstrap: true, mode: "historical" },
    confirmText: "RESET AND BOOTSTRAP",
    warningLines: [
      "Deletes current officials, elections, candidates, and NPPs.",
      "Retires existing characters but preserves user profiles/accounts.",
      "Runs the consolidated historical bootstrap after reset.",
    ],
    successPrefix: "Reset + bootstrap completed",
  },
  resetAndBootstrapVacant: {
    title: "Reset + vacant bootstrap",
    description:
      "Clears gameplay state, then rebuilds the full runtime world into a vacant-office setup.",
    endpoint: "/api/admin/reset",
    body: { bootstrap: true, mode: "vacant" },
    confirmText: "RESET VACANT",
    warningLines: [
      "Deletes current officials, elections, candidates, and NPPs.",
      "Retires existing characters but preserves user profiles/accounts.",
      "Runs the consolidated vacant-world bootstrap after reset.",
    ],
    successPrefix: "Reset + vacant bootstrap completed",
  },
  fullReset: {
    title: "Delete all data",
    description:
      "Deletes player accounts and all characters. Admin, moderator, and banned accounts are kept. This is irreversible.",
    endpoint: "/api/admin/reset?deleteProfiles=true",
    confirmText: "DELETE ALL",
    warningLines: [
      "Deletes all player accounts. Admin, moderator, and banned accounts are kept, so bans survive.",
      "Deletes all characters permanently (including admin characters).",
      "Clears gameplay state, logs, and elections.",
    ],
    successPrefix: "Full reset completed",
  },
};

function buildResultMessage(
  prefix: string,
  data: {
    resetStatus?: string;
    readiness?: ResetSeedReadiness;
    details?: {
      officialsDeleted?: number;
      electionsDeleted?: number;
      nppsDeleted?: number;
      charactersRetired?: number;
      charactersDeleted?: number;
      usersDeleted?: number;
      actionLogsCleared?: number;
      demographicsReset?: number;
      customPartiesDeleted?: number;
    };
    bootstrap?: boolean;
    bootstrapMode?: string | null;
    logs?: string[];
  }
) {
  const details = data.details ?? {};
  const blocked = data.readiness?.status === "blocked" || data.resetStatus === "partial";
  const lines = [
    blocked ? "Reset completed with blocked readiness. Maintenance remains enabled." : prefix,
    data.readiness ? `- Seed readiness: ${data.readiness.status}` : null,
    data.readiness?.error ? `- Audit error: ${data.readiness.error}` : null,
    ...(data.readiness?.criticalChecks ?? []).map(
      (check) => `- ${check.id}: ${check.note ?? check.metric}`
    ),
    `- Officials deleted: ${details.officialsDeleted ?? 0}`,
    `- Elections deleted: ${details.electionsDeleted ?? 0}`,
    `- NPPs deleted: ${details.nppsDeleted ?? 0}`,
    details.charactersRetired != null
      ? `- Characters retired: ${details.charactersRetired}`
      : `- Characters deleted: ${details.charactersDeleted ?? 0}`,
    details.usersDeleted != null ? `- Users deleted: ${details.usersDeleted}` : null,
    `- Demographics reset: ${details.demographicsReset ?? 0}`,
    `- Custom parties deleted: ${details.customPartiesDeleted ?? 0}`,
    `- Action logs cleared: ${details.actionLogsCleared ?? 0}`,
    data.bootstrap ? `- Bootstrap mode: ${data.bootstrapMode ?? "historical"}` : null,
  ].filter(Boolean);

  return lines.join("\n");
}

type IterationType = "Alpha" | "Beta" | "Iteration";

export function GameResetControls() {
  const router = useRouter();
  const [loading, setLoading] = useState<ResetType | null>(null);
  const [message, setMessage] = useState("");
  const [logs, setLogs] = useState<string[]>([]);
  const [resetProgress, setResetProgress] = useState(0);
  const [resetStage, setResetStage] = useState("");
  const [presets, setPresets] = useState<ResetPreset[]>([]);
  const [selectedPreset, setSelectedPreset] = useState("2027-default");
  const [startingParties, setStartingParties] = useState<"default" | "none" | "no-npps">("default");
  const [rpMode, setRpMode] = useState(false);
  const [openCountries, setOpenCountries] = useState<string[] | null>(null);
  const [startYear, setStartYear] = useState(2027);
  const [startWeek, setStartWeek] = useState(1);
  // In-progress text in the year/week fields; null shows the committed date.
  const [yearDraft, setYearDraft] = useState<string | null>(null);
  const [weekDraft, setWeekDraft] = useState<string | null>(null);
  const [currentIteration, setCurrentIteration] = useState<{
    type: IterationType;
    number: number;
  } | null>(null);
  const [iterationType, setIterationType] = useState<IterationType>("Alpha");
  const [iterationNumber, setIterationNumber] = useState("1");

  useEffect(() => {
    // Fetch presets and current iteration in parallel
    Promise.all([
      fetch("/api/admin/reset/presets").then((r) => r.json()),
      fetch("/api/game-time").then((r) => r.json()),
    ])
      .then(([presetData, gameData]) => {
        if (presetData.presets) setPresets(presetData.presets);
        const iter = gameData.iteration;
        if (iter) {
          setCurrentIteration(iter);
          setIterationType(iter.type);
          setIterationNumber(String(iter.number + 1));
        }
      })
      .catch(() => {
        setPresets([
          {
            id: "2027-default",
            name: "2027 Start Date - Default Parties",
            description: "January 2027 with all 20 core countries",
            countries: ["US", "UK"],
          },
        ]);
      });
  }, []);

  const handleReset = async (type: ResetType) => {
    const noStartingParties =
      supportsNoStartingParties(selectedPreset) && startingParties === "none";
    const config =
      noStartingParties && type === "resetAndBootstrap"
        ? {
            ...RESET_CONFIG[type],
            title: "Reset + no parties",
            warningLines: [
              ...RESET_CONFIG[type].warningLines.slice(0, 2),
              "Player countries start with no political parties or political NPP officeholders. Their offices are vacant for player elections; background countries keep their governments.",
            ],
            successPrefix: "Reset + no parties bootstrap completed",
          }
        : startingParties === "no-npps" && type === "resetAndBootstrap"
          ? {
              ...RESET_CONFIG[type],
              title: "Reset + no NPPs",
              warningLines: [
                ...RESET_CONFIG[type].warningLines.slice(0, 2),
                "Player countries retain default parties but start without political NPPs or occupied offices. Economic actors and background governments remain.",
              ],
            }
          : RESET_CONFIG[type];
    const unfinishedReason = presets.find((p) => p.id === selectedPreset)?.unfinishedReason;
    const presetName = noStartingParties
      ? `${presets.find((p) => p.id === selectedPreset)?.name ?? selectedPreset} - No starting parties`
      : (presets.find((p) => p.id === selectedPreset)?.name ?? selectedPreset);
    const firstConfirm = [
      `${config.title}`,
      "",
      ...config.warningLines.map((line) => `- ${line}`),
      "",
      `Starting conditions: ${presetName}${startingParties === "no-npps" ? " (No political NPPs in player countries)" : ""}${selectedPreset === "2027-default" && rpMode ? " [RP Mode: 28 regions, 20 open nations]" : ""}`,
      `Reset date: ${startYear}, week ${startWeek}`,
      ...(openCountries ? [`Players can join: ${openCountries.join(", ")}`] : []),
      ...(unfinishedReason ? ["", `This era is not finished. ${unfinishedReason}`] : []),
      "",
      "Continue to typed confirmation?",
    ].join("\n");

    if (!confirm(firstConfirm)) return;

    const confirmation = prompt(
      `Final confirmation required.\n\nType exactly: ${config.confirmText}`
    );
    if (confirmation !== config.confirmText) {
      setLogs([]);
      setMessage("Action cancelled - confirmation text did not match");
      return;
    }

    setLoading(type);
    setMessage("");
    setLogs([]);
    setResetProgress(0);
    setResetStage("Starting…");

    try {
      const separator = config.endpoint.includes("?") ? "&" : "?";
      const endpoint = `${config.endpoint}${separator}preset=${encodeURIComponent(selectedPreset)}&stream=1`;

      const iterNum = parseInt(iterationNumber, 10);
      const iteration =
        !isNaN(iterNum) && iterNum > 0 ? { type: iterationType, number: iterNum } : undefined;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...config.body,
          ...(supportsNoStartingParties(selectedPreset) ? { startingParties } : {}),
          ...(selectedPreset === "2027-default" && rpMode
            ? { rpMode: true, regionMode: "rp" as const }
            : { regionMode: "full" as const }),
          ...(unfinishedReason ? { confirmUnfinishedEra: true } : {}),
          ...(openCountries ? { openCountries } : {}),
          iteration,
          startDate: { year: startYear, week: startWeek },
        }),
      });

      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        setMessage(`Error: ${(data as { error?: string }).error || "Failed to run reset action"}`);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let logCount = 0;
      let buf = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          if (!part.startsWith("data: ")) continue;
          try {
            const event = JSON.parse(part.slice(6)) as {
              type: string;
              message?: string;
              data?: Record<string, unknown>;
            };
            if (event.type === "log") {
              logCount++;
              setResetStage(event.message ?? "");
              setLogs((prev) => [...prev, event.message ?? ""]);
              setResetProgress(Math.min(90, Math.round((logCount / 85) * 90)));
            } else if (event.type === "done") {
              setResetProgress(100);
              const data = event.data ?? {};
              const blocked =
                (data.readiness as ResetSeedReadiness | undefined)?.status === "blocked" ||
                data.resetStatus === "partial";
              setResetStage(blocked ? "Readiness blocked" : "Done");
              setMessage(
                buildResultMessage(
                  config.successPrefix,
                  data as Parameters<typeof buildResultMessage>[1]
                )
              );
              setLogs((prev) =>
                Array.isArray((data as { logs?: string[] }).logs)
                  ? (data as { logs: string[] }).logs
                  : prev
              );
              if (type === "fullReset" && !blocked) {
                setTimeout(() => router.push("/register"), 2000);
              }
            } else if (event.type === "error") {
              setMessage(`Error: ${event.message ?? "Reset failed"}`);
            }
          } catch {
            // A partial or malformed event line; wait for the next full event.
          }
        }
      }
    } catch {
      setMessage("Network error - please try again");
    } finally {
      setLoading(null);
    }
  };

  const isError =
    message.startsWith("Error") ||
    message.includes("cancelled") ||
    message.includes("blocked readiness");
  const selectedPresetData = presets.find((p) => p.id === selectedPreset);
  // Newest start date first; stable sort keeps same-year variants
  // (e.g. the 2019 Default / No NPPs / No Parties presets) in their original order.
  const sortedPresets = [...presets].sort((a, b) => presetStartYear(b) - presetStartYear(a));

  // Year + condition button grids, both derived from the preset names so new
  // presets appear automatically. A condition is only clickable when a preset
  // exists for the selected year with that variant suffix.
  const variants = [...new Set([...sortedPresets.map(presetVariant), "No NPPs", "No Parties"])];
  const selectedYear = selectedPresetData ? presetStartYear(selectedPresetData) : null;
  const noStartingParties = supportsNoStartingParties(selectedPreset) && startingParties === "none";
  const openable =
    selectedPreset === "2027-default" && rpMode
      ? selectedPresetData?.openableRp
      : selectedPresetData?.openable;
  const noStartingNpps = selectedPreset === "2027-default" && startingParties === "no-npps";
  const selectedVariant = noStartingParties
    ? "No Parties"
    : noStartingNpps
      ? "No NPPs"
      : selectedPresetData
        ? presetVariant(selectedPresetData)
        : null;
  const findPreset = (year: number, variant: string) =>
    year === 2027 && variant === "No NPPs"
      ? sortedPresets.find((p) => p.id === "2027-default")
      : variant === "No Parties" &&
          sortedPresets.some((p) => presetStartYear(p) === year && supportsNoStartingParties(p.id))
        ? sortedPresets.find((p) => presetStartYear(p) === year && supportsNoStartingParties(p.id))
        : sortedPresets.find((p) => presetStartYear(p) === year && presetVariant(p) === variant);

  const selectConditions = (preset: ResetPreset, variant: string | null) => {
    setSelectedPreset(preset.id);
    if (preset.id !== selectedPreset) setOpenCountries(null);
    if (preset.id !== "2027-default") setRpMode(false);
    setStartingParties(
      supportsNoStartingParties(preset.id) && variant === "No Parties"
        ? "none"
        : preset.id === "2027-default" && variant === "No NPPs"
          ? "no-npps"
          : "default"
    );
  };

  const pickYear = (year: number) => {
    // Keep the current condition when the target year offers it; otherwise
    // fall back to that year's first preset.
    const same = selectedVariant ? findPreset(year, selectedVariant) : undefined;
    const fallback = sortedPresets.find((p) => presetStartYear(p) === year);
    const next = same ?? fallback;
    if (next) {
      selectConditions(next, same ? selectedVariant : presetVariant(next));
      setStartYear(year);
      setStartWeek(1);
    }
  };

  const canonicalPresets = sortedPresets.filter(
    (preset) => preset.id === `${presetStartYear(preset)}-default`
  );
  const eraYears = canonicalPresets.map(presetStartYear).sort((a, b) => a - b);
  const dateIndex = (startYear - MIN_RESET_YEAR) * WEEKS_PER_YEAR + (startWeek - 1);
  const maxDateIndex = (MAX_RESET_YEAR - MIN_RESET_YEAR + 1) * WEEKS_PER_YEAR - 1;
  const progress = maxDateIndex === 0 ? 0 : dateIndex / maxDateIndex;
  const lowerEra = [...eraYears].reverse().find((year) => year <= startYear) ?? eraYears[0];
  const upperEra = eraYears.find((year) => year >= startYear) ?? eraYears[eraYears.length - 1];
  const exactYear = startYear + (startWeek - 1) / WEEKS_PER_YEAR;
  const blend =
    lowerEra === upperEra
      ? 0
      : Math.max(0, Math.min(1, (exactYear - lowerEra) / (upperEra - lowerEra)));

  const setDateFromIndex = (index: number) => {
    const clamped = Math.max(0, Math.min(maxDateIndex, index));
    const year = MIN_RESET_YEAR + Math.floor(clamped / WEEKS_PER_YEAR);
    const week = (clamped % WEEKS_PER_YEAR) + 1;
    setStartYear(year);
    setStartWeek(week);

    const baseYear = [...eraYears].reverse().find((candidate) => candidate <= year) ?? eraYears[0];
    const sameVariant = selectedVariant ? findPreset(baseYear, selectedVariant) : undefined;
    const canonical = findPreset(baseYear, "Default Parties");
    const next =
      sameVariant ?? canonical ?? sortedPresets.find((p) => presetStartYear(p) === baseYear);
    if (next) selectConditions(next, sameVariant ? selectedVariant : presetVariant(next));
  };

  // Typed year/week commit through the same path as the slider, so the base
  // world and metric blend follow. A partial entry ("19") stays in the draft
  // until it is a valid date; blur drops the draft back to the committed value.
  const setDate = (year: number, week: number) =>
    setDateFromIndex((year - MIN_RESET_YEAR) * WEEKS_PER_YEAR + (week - 1));

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
        <label className="mb-2 block text-body font-medium">Starting conditions</label>

        <div className="mb-3 flex items-end justify-between gap-4">
          <div>
            <p className="text-body-sm font-medium text-muted">Reset date</p>
            <div className="mt-1 flex items-baseline gap-2">
              <input
                type="number"
                inputMode="numeric"
                min={MIN_RESET_YEAR}
                max={MAX_RESET_YEAR}
                value={yearDraft ?? String(startYear)}
                onChange={(event) => {
                  setYearDraft(event.target.value);
                  const year = Number(event.target.value);
                  if (Number.isInteger(year) && year >= MIN_RESET_YEAR && year <= MAX_RESET_YEAR) {
                    setDate(year, startWeek);
                  }
                }}
                onBlur={() => setYearDraft(null)}
                disabled={loading !== null}
                aria-label="Reset year"
                className="w-[6ch] [appearance:textfield] rounded-md border border-transparent bg-transparent px-1 text-heading font-semibold tabular-nums hover:border-card-border focus:border-primary focus:outline-none disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <label className="flex items-baseline gap-1 text-body-lg text-muted">
                Week
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={WEEKS_PER_YEAR}
                  value={weekDraft ?? String(startWeek)}
                  onChange={(event) => {
                    setWeekDraft(event.target.value);
                    const week = Number(event.target.value);
                    if (Number.isInteger(week) && week >= 1 && week <= WEEKS_PER_YEAR) {
                      setDate(startYear, week);
                    }
                  }}
                  onBlur={() => setWeekDraft(null)}
                  disabled={loading !== null}
                  aria-label="Reset week"
                  className="w-[4.5ch] [appearance:textfield] rounded-md border border-transparent bg-transparent px-1 tabular-nums text-foreground hover:border-card-border focus:border-primary focus:outline-none disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
              </label>
            </div>
          </div>
          <p className="text-right text-body-sm text-muted">
            Base world: <span className="font-medium text-foreground">{selectedYear}</span>
            <br />
            {lowerEra === upperEra
              ? `At the ${lowerEra} metric anchor`
              : `Year-aware metrics: ${Math.round((1 - blend) * 100)}% ${lowerEra} / ${Math.round(blend * 100)}% ${upperEra}`}
          </p>
        </div>

        <div className="relative mb-2 h-12" aria-hidden="true">
          <div className="absolute inset-x-0 top-2 flex h-8 items-end gap-[2px] overflow-hidden rounded-lg px-1">
            {Array.from({ length: MAX_RESET_YEAR - MIN_RESET_YEAR + 1 }, (_, index) => {
              const year = MIN_RESET_YEAR + index;
              const lit = year < startYear || (year === startYear && startWeek > 1);
              const anchor = eraYears.includes(year);
              return (
                <span
                  key={year}
                  className={`min-w-0 flex-1 rounded-full transition-all duration-150 ${
                    lit
                      ? "bg-primary shadow-[0_0_9px_color-mix(in_srgb,var(--primary)_75%,transparent)]"
                      : "bg-card-border"
                  } ${anchor ? "h-8" : "h-4"}`}
                />
              );
            })}
          </div>
          <input
            type="range"
            min={0}
            max={maxDateIndex}
            step={1}
            value={dateIndex}
            onChange={(event) => setDateFromIndex(Number(event.target.value))}
            disabled={loading !== null}
            aria-label="Reset year and week"
            aria-valuetext={`${startYear}, week ${startWeek}`}
            className="absolute inset-0 z-10 h-12 w-full cursor-ew-resize opacity-0 disabled:cursor-not-allowed"
          />
          <span
            className="pointer-events-none absolute top-0 z-20 h-12 w-1 rounded-full bg-white shadow-[0_0_8px_3px_color-mix(in_srgb,var(--primary)_80%,transparent)]"
            style={{ left: `calc(${progress * 100}% - 2px)` }}
          />
        </div>

        <div className="mb-4 flex justify-between gap-1">
          {canonicalPresets
            .slice()
            .sort((a, b) => presetStartYear(a) - presetStartYear(b))
            .map((preset) => {
              const year = presetStartYear(preset);
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => pickYear(year)}
                  disabled={loading !== null}
                  className={`rounded px-1.5 py-1 text-body-sm font-semibold tabular-nums transition-colors ${
                    selectedYear === year
                      ? "bg-primary/15 text-primary"
                      : preset.unfinishedReason
                        ? "text-muted/60 hover:text-foreground"
                        : "text-foreground hover:text-primary"
                  }`}
                >
                  {year}
                </button>
              );
            })}
        </div>

        {selectedPresetData?.unfinishedReason && (
          <p className="mb-4 text-body-sm text-muted">
            This era is not finished. {selectedPresetData.unfinishedReason} Players should not be
            given this world yet.
          </p>
        )}

        <p className="mb-1.5 text-body-sm font-medium text-muted">Special conditions</p>
        <div className="flex flex-wrap gap-2">
          {variants.map((variant) => {
            const target = selectedYear !== null ? findPreset(selectedYear, variant) : undefined;
            const active = selectedVariant === variant && target !== undefined;
            return (
              <button
                key={variant}
                type="button"
                onClick={() => target && selectConditions(target, variant)}
                disabled={loading !== null || !target}
                aria-pressed={active}
                title={
                  target
                    ? undefined
                    : `Not available for a ${selectedYear ?? "…"} start — no such preset`
                }
                className={`px-4 py-2 text-body ${
                  target ? pillClass(active) : `${PILL_SHAPE} cursor-not-allowed text-muted/40`
                } ${loading !== null ? "opacity-50" : ""}`}
              >
                {variant}
              </button>
            );
          })}
        </div>

        {selectedPreset === "2027-default" && (
          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-card-border bg-background/60 p-3">
            <input
              type="checkbox"
              checked={rpMode}
              onChange={(event) => {
                setRpMode(event.target.checked);
                setOpenCountries(null);
              }}
              disabled={loading !== null}
              className="mt-0.5 h-4 w-4 accent-primary"
            />
            <span className="text-body-sm">
              <span className="font-semibold text-foreground">
                Realpolitik Mode (28 regions, 20 open nations)
              </span>
              <span className="mt-0.5 block text-muted">
                Collapses active 2027 nations into 28 macro-regions and runs Canada, Poland, and
                Sweden as background economies.
              </span>
            </span>
          </label>
        )}

        {openable && openable.length > 0 && (
          <OpenCountriesPicker
            countries={openable}
            open={openCountries}
            onChange={setOpenCountries}
            disabled={loading !== null}
          />
        )}

        {selectedPresetData && (
          <p className="mt-3 text-body-sm text-muted">
            {noStartingParties
              ? `${selectedYear} world data with no starting parties in player countries. Their political offices start vacant for player-created parties and elections. Background countries keep their modeled parties and governments.`
              : noStartingNpps
                ? "Default parties remain, with no political NPPs or occupied political offices in player countries. Economic actors and background governments are preserved."
                : selectedPresetData.description}
          </p>
        )}
      </div>

      {/* ── Iteration Selector ──────────────────────────────────────── */}
      <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
        <div className="mb-3 flex items-center gap-3">
          <span className="text-body font-medium">Current iteration:</span>
          {currentIteration ? (
            <span className="rounded-md bg-primary/20 px-2.5 py-1 text-body font-semibold text-primary">
              {currentIteration.type} {currentIteration.number}
            </span>
          ) : (
            <span className="text-body text-muted italic">Not set</span>
          )}
        </div>

        <label className="mb-2 block text-body font-medium">New Iteration (applied on reset)</label>
        <div className="flex items-center gap-3">
          <select
            value={iterationType}
            onChange={(e) => setIterationType(e.target.value as IterationType)}
            disabled={loading !== null}
            className="rounded-lg border border-card-border bg-background px-3 py-2 text-body focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="Alpha">Alpha</option>
            <option value="Beta">Beta</option>
            <option value="Iteration">Iteration</option>
          </select>
          <input
            type="number"
            min={1}
            value={iterationNumber}
            onChange={(e) => setIterationNumber(e.target.value)}
            disabled={loading !== null}
            className="w-20 rounded-lg border border-card-border bg-background px-3 py-2 text-body focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            placeholder="#"
          />
          <span className="text-body-sm text-muted">
            → {iterationType} {iterationNumber || "?"}
          </span>
          <button
            type="button"
            disabled={loading !== null || !iterationNumber || parseInt(iterationNumber, 10) < 1}
            onClick={async () => {
              const num = parseInt(iterationNumber, 10);
              if (isNaN(num) || num < 1) return;
              try {
                const res = await fetch("/api/game-time", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ iteration: { type: iterationType, number: num } }),
                });
                if (res.ok) {
                  setCurrentIteration({ type: iterationType, number: num });
                  setMessage(`Iteration set to ${iterationType} ${num}`);
                } else {
                  const data = await res.json();
                  setMessage(`Error: ${apiErrorText(data, "Failed to set iteration")}`);
                }
              } catch {
                setMessage("Network error setting iteration");
              }
            }}
            className="rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors disabled:opacity-50"
          >
            Set now
          </button>
        </div>
      </div>

      {loading && (
        <div className="rounded-xl border border-card-border bg-card p-5 space-y-3">
          <div className="flex items-center justify-between text-body">
            <span className="font-medium text-foreground">{RESET_CONFIG[loading].title}</span>
            <span className="text-muted tabular-nums">{resetProgress}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-card-border">
            <div
              className="h-full rounded-full bg-primary transition-all duration-300 ease-out"
              style={{ width: `${resetProgress}%` }}
            />
          </div>
          <p className="text-body-sm text-muted truncate">{resetStage}</p>
        </div>
      )}

      {message && (
        <div
          className={`whitespace-pre-line rounded-lg border p-3 text-body ${
            isError
              ? "border-red-500/30 bg-red-500/10 text-red-400"
              : "border-green-500/30 bg-green-500/10 text-green-400"
          }`}
        >
          {message}
        </div>
      )}

      {logs.length > 0 && (
        <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
          <p className="mb-2 text-body font-medium">Bootstrap logs</p>
          <ul className="space-y-1 text-body-sm font-mono text-muted">
            {logs.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
        <p className="text-body font-semibold">Reset modes</p>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-yellow-500/20 bg-yellow-500/5 p-3">
            <p className="text-body font-medium text-yellow-200">Reset only</p>
            <p className="mt-1 text-body-sm leading-relaxed text-muted">
              Use this when you only want to clear live gameplay state and restore the selected
              preset. It does not rebuild the full world bootstrap collections.
            </p>
          </div>
          <div className="rounded-lg border border-red-500/20 bg-red-500/5 p-3">
            <p className="text-body font-medium text-red-200">Reset + bootstrap</p>
            <p className="mt-1 text-body-sm leading-relaxed text-muted">
              Use this when the game world itself needs to be rebuilt after reset. Historical mode
              restores occupied offices; vacant mode leaves offices open for fresh play.
            </p>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium">{RESET_CONFIG.reset.title}</p>
            <p className="mt-1 text-body text-muted">{RESET_CONFIG.reset.description}</p>
          </div>
          <button
            onClick={() => handleReset("reset")}
            disabled={loading !== null}
            className="min-h-[44px] shrink-0 rounded-lg border border-yellow-500/50 bg-yellow-500/10 px-4 py-2 text-body font-medium text-yellow-300 transition-colors hover:bg-yellow-500/20 disabled:opacity-50"
          >
            {loading === "reset" ? "Running..." : "Reset only"}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium">
              {noStartingParties
                ? "Reset + no parties"
                : noStartingNpps
                  ? "Reset + no NPPs"
                  : RESET_CONFIG.resetAndBootstrap.title}
            </p>
            <p className="mt-1 text-body text-muted">
              {noStartingParties
                ? `Rebuilds the ${selectedYear} world with vacant political offices and no starting parties in player countries.`
                : noStartingNpps
                  ? "Rebuilds the 2027 world with default parties and vacant political offices in player countries."
                  : RESET_CONFIG.resetAndBootstrap.description}
            </p>
          </div>
          <button
            onClick={() => handleReset("resetAndBootstrap")}
            disabled={loading !== null}
            className="min-h-[44px] shrink-0 rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-2 text-body font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:opacity-50"
          >
            {loading === "resetAndBootstrap"
              ? "Running..."
              : noStartingParties
                ? "Reset + no parties"
                : noStartingNpps
                  ? "Reset + no NPPs"
                  : "Reset + historical"}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium">{RESET_CONFIG.resetAndBootstrapVacant.title}</p>
            <p className="mt-1 text-body text-muted">
              {RESET_CONFIG.resetAndBootstrapVacant.description}
            </p>
          </div>
          <button
            onClick={() => handleReset("resetAndBootstrapVacant")}
            disabled={loading !== null}
            className="min-h-[44px] shrink-0 rounded-lg border border-orange-500/50 bg-orange-500/10 px-4 py-2 text-body font-medium text-orange-300 transition-colors hover:bg-orange-500/20 disabled:opacity-50"
          >
            {loading === "resetAndBootstrapVacant" ? "Running..." : "Reset + vacant"}
          </button>
        </div>
      </div>

      <hr className="border-card-border" />

      <div className="rounded-xl border border-red-500/50 bg-red-500/10 p-5 sm:p-6">
        <p className="mb-2 text-body font-semibold text-red-400">Extreme danger</p>
        <ul className="mb-4 space-y-1 text-body text-red-300/80">
          <li>• Deletes all player accounts (admin, moderator, and banned accounts kept)</li>
          <li>• Deletes all characters permanently (including admin characters)</li>
          <li>• Clears all game data, logs, and elections</li>
          <li>• Cannot be undone</li>
        </ul>
        <button
          onClick={() => handleReset("fullReset")}
          disabled={loading !== null}
          className="min-h-[44px] rounded-lg bg-red-700 px-4 py-2 text-body font-medium text-white transition-colors hover:bg-red-600 disabled:opacity-50"
        >
          {loading === "fullReset" ? "Deleting..." : "Delete all data"}
        </button>
      </div>
    </div>
  );
}
