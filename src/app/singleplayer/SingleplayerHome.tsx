"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { NppAutonomyLevel } from "@/lib/db/types/gameState";
import { SEED_PRESET_IDS, type SeedPresetId } from "@/lib/constants/turnTime";
import type { SingleplayerStatus } from "@/lib/singleplayerServer";
import {
  DEFAULT_SINGLEPLAYER_FEATURE_FLAGS,
  SINGLEPLAYER_FEATURE_FLAGS,
  type SingleplayerFeatureFlagKey,
} from "@/lib/singleplayerFeatureFlags";

/** One line per era a local player can start from. Keyed so a new preset must be described here. */
const ERA_BLURBS: Record<SeedPresetId, string> = {
  "1953-default": "Post-war order, founding elections, the long boom ahead.",
  "1979-default": "Stagflation, oil shocks and the turn to the right.",
  "1991-default": "The Cold War just ended; nobody agrees what comes next.",
  "1999-default": "Peak globalisation and a surplus to argue over.",
  "2007-default": "The crash is twelve months out.",
  "2019-default": "Polarised, online, and one shock from anything.",
  "2023-default": "Inflation, realignment, and a world that stopped waiting.",
  "2027-default": "Cheap intelligence, costly defence, and debts coming due.",
};

/** Era presets a local player can start from, oldest first. */
const ERA_PRESETS = SEED_PRESET_IDS.map((preset) => ({
  preset,
  label: preset.slice(0, 4),
  blurb: ERA_BLURBS[preset],
}));

const DEFAULT_FALLBACK_PRESET = "2027-default";
const DEFAULT_SEEDABLE_PRESETS: readonly string[] = [DEFAULT_FALLBACK_PRESET];

interface Props {
  status: SingleplayerStatus;
  defaultPreset?: string;
  seedablePresets?: readonly string[];
}

export function SingleplayerHome({
  status,
  defaultPreset = DEFAULT_FALLBACK_PRESET,
  seedablePresets = DEFAULT_SEEDABLE_PRESETS,
}: Props) {
  const router = useRouter();
  const seedableSet = new Set(seedablePresets);
  const initialPreset =
    status.preset && seedableSet.has(status.preset)
      ? status.preset
      : seedableSet.has(defaultPreset)
        ? defaultPreset
        : (seedablePresets[0] ?? defaultPreset);
  const availableEras = ERA_PRESETS.filter((era) => seedableSet.has(era.preset));
  const upcomingEras = ERA_PRESETS.filter((era) => !seedableSet.has(era.preset));
  const [preset, setPreset] = useState(initialPreset);
  const [displayName, setDisplayName] = useState("");
  const [mode, setMode] = useState<"normal" | "head-of-state" | "worldsim">("normal");
  const [difficulty, setDifficulty] = useState<"easy" | "normal" | "hard">("normal");
  const [autonomyLevel, setAutonomyLevel] = useState<NppAutonomyLevel>("v6");
  const [featureFlags, setFeatureFlags] = useState(DEFAULT_SINGLEPLAYER_FEATURE_FLAGS);
  const [phase, setPhase] = useState<"idle" | "running" | "done" | "error">("idle");
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);

  const canStartPreset = seedableSet.has(preset);

  const startNewGame = async () => {
    if (!canStartPreset) return;
    if (status.hasWorld && !confirmOverwrite) {
      setConfirmOverwrite(true);
      return;
    }
    setPhase("running");
    setError(null);
    setLogs([]);
    try {
      const res = await fetch("/api/singleplayer/new-game", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preset,
          mode,
          difficulty,
          autonomyLevel,
          featureFlags,
          displayName: displayName.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        logs?: string[];
        error?: string;
      } | null;
      setLogs(body?.logs ?? []);
      if (!res.ok) {
        setPhase("error");
        setError(apiErrorText(body, `New game failed (${res.status})`));
        return;
      }
      setPhase("done");
      router.push("/");
      router.refresh();
    } catch (err) {
      setPhase("error");
      setError(err instanceof Error ? err.message : "New game failed");
    }
  };

  const running = phase === "running";

  return (
    <div className="flex min-h-screen items-start justify-center bg-background px-4 py-16">
      <div className="w-full max-w-2xl">
        <header className="mb-10">
          <p className="mb-2 text-body-sm font-medium text-primary">Singleplayer</p>
          <h1 className="text-display font-bold tracking-tight">A House Divided</h1>
          <p className="mt-2 text-body text-muted">
            The same world the multiplayer game runs, on this machine, on your clock. Turns advance
            when you press End turn.
          </p>
        </header>

        {status.hasWorld ? (
          <section className="mb-8 rounded border border-card-border bg-card-muted p-5">
            <h2 className="text-body font-semibold text-muted">Current world</h2>
            <dl className="mt-3 grid grid-cols-3 gap-4 text-body">
              <div>
                <dt className="text-muted">Era</dt>
                <dd className="font-medium">
                  {ERA_PRESETS.find((p) => p.preset === status.preset)?.label ??
                    status.preset ??
                    "?"}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Turn</dt>
                <dd className="font-medium">{status.turn ?? "?"}</dd>
              </div>
              <div>
                <dt className="text-muted">Playing as</dt>
                <dd className="font-medium">{status.characterName ?? "no character yet"}</dd>
              </div>
            </dl>
            <Link
              href="/"
              className="mt-5 inline-flex items-center rounded bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition hover:bg-primary/90"
            >
              {status.hasCharacter ? "Continue" : "Create your character"}
            </Link>
          </section>
        ) : null}

        <section className="rounded border border-card-border bg-card-muted p-5">
          <h2 className="text-body font-semibold text-muted">
            {status.hasWorld ? "Start over" : "New game"}
          </h2>

          <fieldset disabled={running} className="mt-4 space-y-4">
            <div className="grid gap-2 sm:grid-cols-2">
              {availableEras.map((era) => (
                <label
                  key={era.preset}
                  className={`cursor-pointer rounded border p-3 transition ${
                    preset === era.preset
                      ? "border-primary bg-primary/10"
                      : "border-card-border hover:border-primary/50"
                  }`}
                >
                  <input
                    type="radio"
                    name="preset"
                    value={era.preset}
                    checked={preset === era.preset}
                    onChange={() => setPreset(era.preset)}
                    className="sr-only"
                  />
                  <span className="block text-heading font-bold">{era.label}</span>
                  <span className="block text-body-sm text-muted">{era.blurb}</span>
                </label>
              ))}
            </div>

            {upcomingEras.length > 0 ? (
              <div className="rounded border border-card-border bg-background/60 p-3">
                <p className="text-body-sm font-semibold text-muted">Upcoming eras</p>
                <p className="mt-1 text-body-sm text-muted">
                  Earlier historical eras are being rebuilt and verified before release.
                </p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {upcomingEras.map((era) => (
                    <label
                      key={era.preset}
                      aria-disabled="true"
                      className="cursor-not-allowed rounded border border-card-border/70 p-3 opacity-60"
                    >
                      <input
                        type="radio"
                        name="preset"
                        value={era.preset}
                        checked={false}
                        disabled
                        readOnly
                        className="sr-only"
                      />
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-heading font-bold">{era.label}</span>
                        <span className="rounded border border-card-border px-2 py-0.5 text-caption font-medium text-muted">
                          Not available
                        </span>
                      </span>
                      <span className="block text-body-sm text-muted">{era.blurb}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <span className="block text-body text-muted">Play mode</span>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                {[
                  ["normal", "Career"],
                  ["head-of-state", "Head of state"],
                  ["worldsim", "World simulation"],
                ].map(([value, label]) => (
                  <label
                    key={value}
                    className="flex cursor-pointer items-center gap-2 rounded border border-card-border p-3 text-body"
                  >
                    <input
                      type="radio"
                      name="mode"
                      checked={mode === value}
                      onChange={() => setMode(value as typeof mode)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-2 text-body">
                <span className="text-muted">Difficulty</span>
                <select
                  value={difficulty}
                  onChange={(event) => setDifficulty(event.target.value as typeof difficulty)}
                  className="rounded border border-card-border bg-background px-3 py-2"
                >
                  <option value="easy">Easy</option>
                  <option value="normal">Normal</option>
                  <option value="hard">Hard</option>
                </select>
              </label>
              <label className="grid gap-2 text-body">
                <span className="text-muted">Autonomous politicians</span>
                <select
                  value={autonomyLevel}
                  onChange={(event) => setAutonomyLevel(event.target.value as typeof autonomyLevel)}
                  className="rounded border border-card-border bg-background px-3 py-2"
                >
                  <option value="off">Off</option>
                  <option value="v4">V4 (classic)</option>
                  <option value="v6">V6 (NPP engine 6, recommended)</option>
                  <option value="v7">V7 (NPP engine 7)</option>
                </select>
              </label>
            </div>

            <details className="rounded border border-card-border bg-background p-3">
              <summary className="cursor-pointer text-body font-semibold">
                Advanced feature flags
              </summary>
              <p className="mt-2 text-body-sm text-muted">
                Shipped defaults are recommended. Turn systems off only when you want a narrower
                local simulation.
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {SINGLEPLAYER_FEATURE_FLAGS.map((flag) => (
                  <label
                    key={flag.key}
                    className="flex cursor-pointer gap-3 rounded border border-card-border p-3"
                  >
                    <input
                      type="checkbox"
                      aria-label={flag.label}
                      checked={featureFlags[flag.key]}
                      onChange={(event) =>
                        setFeatureFlags((current) => ({
                          ...current,
                          [flag.key as SingleplayerFeatureFlagKey]: event.target.checked,
                        }))
                      }
                      className="mt-1"
                    />
                    <span>
                      <span className="block text-body font-medium">{flag.label}</span>
                      <span className="block text-body-sm text-muted">{flag.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            </details>

            <label className="block text-body">
              <span className="text-muted">Your name (optional)</span>
              <input
                type="text"
                value={displayName}
                maxLength={40}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Player"
                className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2 text-body outline-none focus:border-primary"
              />
            </label>

            {status.hasWorld && confirmOverwrite && !running ? (
              <p className="rounded border border-error/40 bg-error/5 p-3 text-body text-error">
                This replaces your current world and character. Press again to confirm.
              </p>
            ) : null}

            <button
              type="button"
              disabled={!canStartPreset}
              onClick={startNewGame}
              className="inline-flex items-center gap-2 rounded bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-wait disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
            >
              {running ? (
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />
              ) : null}
              {running
                ? "Building the world"
                : status.hasWorld && confirmOverwrite
                  ? "Yes, start over"
                  : "Start"}
            </button>
          </fieldset>

          {running ? (
            <p className="mt-3 text-body-sm text-muted">
              Seeding countries, parties, markets and the electorate. This takes a minute or two on
              a laptop.
            </p>
          ) : null}

          {error ? (
            <p role="alert" className="mt-3 text-body text-error">
              {error}
            </p>
          ) : null}

          {logs.length > 0 && phase !== "done" ? (
            <pre className="mt-4 max-h-64 overflow-auto rounded border border-card-border bg-background p-3 text-body-sm text-muted">
              {logs.join("\n")}
            </pre>
          ) : null}
        </section>
      </div>
    </div>
  );
}
