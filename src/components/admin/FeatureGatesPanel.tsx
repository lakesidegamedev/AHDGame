"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import { DEFAULT_GAME_STATE_FLAGS } from "@/lib/seeds/reference/featureFlagDefaults";
import type { ResetSystem, ResetSystemVersion } from "@/lib/resetVersions/rules";
import type { NppAutonomyLevel } from "@/lib/db/types/gameState";
import {
  isRetiredAutonomyLevel,
  normalizeSelectableAutonomyLevel,
  type NppSelectableAutonomyLevel,
} from "@/lib/nppAutonomy/levels";

type NppForeignPolicyMode = "off" | "shadow" | "active";
type NppForeignPolicyStage = "votes" | "proposals" | "trade" | "support" | "war";
type NppEntryViabilityMode = "off" | "observe" | "enforce";

export const VERSION_GATES: { system: ResetSystem; label: string; desc: string }[] = [
  {
    system: "metrics",
    label: "Metrics",
    desc: "v1 keeps the live metric calculations and displays. v2 will use the reset-era metric model.",
  },
  {
    system: "legislation",
    label: "Legislation",
    desc: "v1 keeps the live law catalog and proposal modal. v2 will switch both the laws and the Guided Path proposal modal together.",
  },
  {
    system: "cabinet",
    label: "Cabinet",
    desc: "v1 keeps the live Cabinet behavior. v2 will switch to portfolios, departmental funding, and revised ministerial actions.",
  },
  {
    system: "demographics",
    label: "Demographics",
    desc: "v1 keeps today's electorate and turnout model. v2 connects the live population to voter composition, adds an explainable participation ledger, and makes issue contrast matter.",
  },
];

interface BooleanGate {
  key: string;
  label: string;
  desc: string;
}

// Mirrors FEATURE_GATE_BOOLEAN_KEYS in /api/admin/feature-gates.
//
// Exported so `featureGateParity.test.ts` can hold the two lists in agreement.
// `key` is a bare string and the route's enum is the real contract, so nothing
// but that test stops a gate being added to one side and silently missing from
// the other — which ships a flag no admin can reach, or a dead toggle.
export const BOOLEAN_GATES: BooleanGate[] = [
  { key: "forexEnabled", label: "Forex", desc: "Multi-currency exchange-rate system." },
  {
    key: "nppCorpStrategyEnabled",
    label: "NPP corp strategy loop",
    desc: "NPP-run corporations switch approach (expand, harvest, defend, retrench, pivot) when the current one stops improving their margin. Off pins every corp to expand, which is the pre-v5 behaviour.",
  },
  {
    key: "playerRandomEventsEnabled",
    label: "Player random events",
    desc: "PREE offers new players random events.",
  },
  {
    key: "livingConflictsEnabled",
    label: "Living conflicts and global responses",
    desc: "1.3 phased world conflicts, role-specific government responses, and aggregate outcomes. Enabling retires the legacy Vietnam choice chain.",
  },
  {
    key: "autoDisastersEnabled",
    label: "Auto crises & disasters",
    desc: "Master gate for the automatic crisis/disaster system.",
  },
  {
    key: "sectorTechTreesEnabled",
    label: "Sector tech trees",
    desc: "Decade-gated R&D tech trees per sector.",
  },
  {
    key: "eraSystemEnabled",
    label: "Era system",
    desc: "Decade eras: era stamps + wire news at rollover, and approval/metric thresholds drift with the in-game decade. Review scripts/debug/era-approval-dryrun.ts before enabling.",
  },
  {
    key: "appropriationsEnabled",
    label: "Omnibus appropriations",
    desc: "Enable the omnibus appropriations workbench, chamber amendments, and legislative supply tracking.",
  },
  {
    key: "universalTaxesEnabled",
    label: "Universal tax suite",
    desc: "Enable universal corporate, bank, carbon, excise, wealth, inheritance, and tiered capital-gains tax bases.",
  },
  {
    key: "annualAppropriationsEnforcementEnabled",
    label: "Annual budget spending enforcement",
    desc: "Enforce enacted annual spending caps and unappropriated discretionary cuts for US and Canada. Off runs in preview mode.",
  },
  {
    key: "partyPurgeEnabled",
    label: "Chair instant purge",
    desc: "Allow party Chairs (or acting Vice-Chairs) to immediately expel regular members on a 48-turn cooldown with infamy and influence costs.",
  },
];

/** Default when gameConfig omits the lever (matches commandEconomyTurn). */
const COMMAND_ECONOMY_DEFAULT_TOLERANCE = 0.3;

const isDefaultOn = (key: string): boolean =>
  (DEFAULT_GAME_STATE_FLAGS as Record<string, unknown>)[key] === true;

const NPP_LEVELS: { value: NppSelectableAutonomyLevel; label: string; blurb: string }[] = [
  { value: "off", label: "Off", blurb: "No NPP autonomy anywhere." },
  {
    value: "v4",
    label: "v4 (classic global autonomy)",
    blurb:
      "Full economic and political NPP agency in every country using the classic pre-engine-6 behavior.",
  },
  {
    value: "v6",
    label: "v6 (NPP engine 6)",
    blurb:
      "Persistent governing goals, smarter candidate placement, vote counting, goal-judged ministers, value investing, CEO track records and plant capacity management. Default for new singleplayer worlds and the current live world tier.",
  },
  {
    value: "v7",
    label: "v7 (NPP engine 7)",
    blurb:
      "Includes all engine 6 behavior plus upcoming engine 7 stages: political memory, reciprocal dealmaking, factions and coalitions, competitive campaigns and smarter NPP corporations.",
  },
];

/**
 * The autonomy level says WHICH activities autonomous politicians may perform.
 * How competently they perform them is the local-world difficulty setting, which
 * does not appear here because it is not a hosted-world lever.
 */
const NPP_LEVEL_AXIS_NOTE =
  "Sets which activities autonomous politicians may perform. How well they perform them is the local-world difficulty setting, not this control.";

const NPP_FOREIGN_POLICY_MODES: {
  value: NppForeignPolicyMode;
  label: string;
  blurb: string;
}[] = [
  { value: "off", label: "Off", blurb: "Do not plan or execute autonomous foreign policy." },
  {
    value: "shadow",
    label: "Shadow",
    blurb: "Score and audit decisions without changing diplomacy, trade, or conflicts.",
  },
  {
    value: "active",
    label: "Active",
    blurb: "Execute at most one scored action per country and strategic cycle.",
  },
];

const NPP_FOREIGN_POLICY_STAGES: {
  value: NppForeignPolicyStage;
  label: string;
  blurb: string;
}[] = [
  { value: "votes", label: "Votes", blurb: "Cast scored votes on pending organization business." },
  {
    value: "proposals",
    label: "Proposals",
    blurb: "Also table trade, aid, sanctions, and statement proposals.",
  },
  {
    value: "trade",
    label: "Trade",
    blurb: "Also introduce targeted tariff bills and manage temporary embargoes.",
  },
  {
    value: "support",
    label: "Support",
    blurb: "Also provide non-belligerent material support in existing wars.",
  },
  {
    value: "war",
    label: "War",
    blurb: "Also seek guarded war entry, conduct operations, and pursue peace.",
  },
];

const NPP_ENTRY_VIABILITY_MODES: {
  value: NppEntryViabilityMode;
  label: string;
  blurb: string;
}[] = [
  { value: "off", label: "Off", blurb: "Use the legacy autonomous mine placement rules." },
  {
    value: "observe",
    label: "Observe",
    blurb: "Record which mature losing cohorts would be blocked, but place mines normally.",
  },
  {
    value: "enforce",
    label: "Enforce",
    blurb: "Block only new autonomous mines in mature cohorts that fail the viability gate.",
  },
];

interface GatesState {
  booleans: Record<string, boolean>;
  nppAutonomyLevel: NppAutonomyLevel;
  nppForeignPolicyMode: NppForeignPolicyMode;
  nppForeignPolicyStage: NppForeignPolicyStage;
  nppEntryViabilityMode: NppEntryViabilityMode;
  resetSystemVersions: Record<ResetSystem, ResetSystemVersion>;
  resetSystemSelections: Record<ResetSystem, ResetSystemVersion>;
  resetV2Ready: Record<ResetSystem, boolean>;
}

function DefaultBadge() {
  return (
    <span
      className="shrink-0 rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider"
      style={{ background: "rgba(59,130,246,0.12)", color: "var(--primary)" }}
      title="Enabled by default on every fresh seed / reset"
    >
      Seed default
    </span>
  );
}

export function FeatureGatesPanel() {
  const [state, setState] = useState<GatesState | null>(null);
  const [commandEconomyEnabled, setCommandEconomyEnabled] = useState(false);
  const [fomcEnabled, setFomcEnabled] = useState(true);
  const [commandEconomyTolerance, setCommandEconomyTolerance] = useState(
    COMMAND_ECONOMY_DEFAULT_TOLERANCE
  );
  const [retailV2Enabled, setRetailV2Enabled] = useState(false);
  const [bondPoolDepositAllocationEnabled, setBondPoolDepositAllocationEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState("");

  const fetchState = useCallback(async () => {
    try {
      const [gatesRes, marketRes] = await Promise.all([
        fetch("/api/admin/feature-gates"),
        fetch("/api/admin/config/market"),
      ]);
      if (gatesRes.ok) setState((await gatesRes.json()) as GatesState);
      // Command-economy flags live on the market config route (gameConfig),
      // not /feature-gates.
      if (marketRes.ok) {
        const data = (await marketRes.json()) as {
          commandEconomyEnabled?: boolean;
          fomcEnabled?: boolean;
          commandEconomySecondEconomyTolerance?: number;
          retailV2Enabled?: boolean;
          bondPoolDepositAllocationEnabled?: boolean;
        };
        setCommandEconomyEnabled(data.commandEconomyEnabled === true);
        setFomcEnabled(data.fomcEnabled !== false);
        setCommandEconomyTolerance(
          typeof data.commandEconomySecondEconomyTolerance === "number"
            ? data.commandEconomySecondEconomyTolerance
            : COMMAND_ECONOMY_DEFAULT_TOLERANCE
        );
        setRetailV2Enabled(data.retailV2Enabled === true);
        setBondPoolDepositAllocationEnabled(data.bondPoolDepositAllocationEnabled === true);
      }
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchState();
  }, [fetchState]);

  const post = useCallback(async (body: unknown, savingId: string) => {
    setSavingKey(savingId);
    setError("");
    try {
      const res = await fetch("/api/admin/feature-gates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as Partial<GatesState> & { error?: string };
      if (!res.ok) {
        setError(apiErrorText(data, "Failed to update gate"));
        return;
      }
      if (
        data.booleans &&
        data.nppAutonomyLevel &&
        data.nppForeignPolicyMode &&
        data.nppForeignPolicyStage &&
        data.nppEntryViabilityMode &&
        data.resetSystemVersions &&
        data.resetSystemSelections &&
        data.resetV2Ready
      ) {
        setState({
          booleans: data.booleans,
          nppAutonomyLevel: data.nppAutonomyLevel,
          nppForeignPolicyMode: data.nppForeignPolicyMode,
          nppForeignPolicyStage: data.nppForeignPolicyStage,
          nppEntryViabilityMode: data.nppEntryViabilityMode,
          resetSystemVersions: data.resetSystemVersions,
          resetSystemSelections: data.resetSystemSelections,
          resetV2Ready: data.resetV2Ready,
        });
      }
    } catch {
      setError("Network error");
    } finally {
      setSavingKey(null);
    }
  }, []);

  /** PATCH market config flags. */
  const patchMarketFlags = useCallback(async (body: Record<string, unknown>, savingId: string) => {
    setSavingKey(savingId);
    setError("");
    try {
      const res = await fetch("/api/admin/config/market", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(apiErrorText(data, "Failed to update market configuration"));
        return;
      }
      if (typeof body.commandEconomyEnabled === "boolean") {
        setCommandEconomyEnabled(body.commandEconomyEnabled);
      }
      if (typeof body.commandEconomySecondEconomyTolerance === "number") {
        setCommandEconomyTolerance(body.commandEconomySecondEconomyTolerance);
      }
      if (typeof body.retailV2Enabled === "boolean") {
        setRetailV2Enabled(body.retailV2Enabled);
      }
      if (typeof body.fomcEnabled === "boolean") {
        setFomcEnabled(body.fomcEnabled);
      }
      if (typeof body.bondPoolDepositAllocationEnabled === "boolean") {
        setBondPoolDepositAllocationEnabled(body.bondPoolDepositAllocationEnabled);
      }
    } catch {
      setError("Network error");
    } finally {
      setSavingKey(null);
    }
  }, []);

  if (loading) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
        <div className="flex items-center gap-2">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <span className="text-body text-muted">Loading feature gates…</span>
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
        <p className="text-body text-destructive">Could not load feature gates.</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card sm:p-6">
      <div className="mb-4">
        <h3 className="text-body-lg font-semibold">Feature gates</h3>
        <p className="text-body-sm leading-relaxed text-muted">
          One control surface for every game feature flag, plus the command economy. Gates marked{" "}
          <span className="font-semibold text-primary">seed default</span> ship enabled on every
          fresh world; the rest are staged rollouts. NPP economy and line of credit are core systems
          — always on, no longer gated.
        </p>
      </div>

      {error ? (
        <p className="mb-3 text-body-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}

      <div
        className="mb-2 grid grid-cols-1 items-start gap-2 sm:grid-cols-2"
        aria-label="Reset-era system versions"
      >
        {VERSION_GATES.map((gate) => {
          const liveVersion = state.resetSystemVersions[gate.system];
          const selection = state.resetSystemSelections?.[gate.system] ?? liveVersion;
          const v2Ready = state.resetV2Ready[gate.system];
          return (
            <div
              key={gate.system}
              className="min-w-0 rounded-lg border border-card-border bg-background/40 p-3"
            >
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-body font-semibold">{gate.label}</span>
                <span className="text-body-sm font-medium text-muted">{liveVersion} live</span>
                <div className="inline-flex shrink-0 gap-1 rounded-lg border border-card-border bg-card p-1">
                  {(["v1", "v2"] as const).map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      disabled={savingKey === gate.system || (choice === "v2" && !v2Ready)}
                      title={
                        choice === "v2" && !v2Ready
                          ? "Available after the complete v2 runtime path is released"
                          : undefined
                      }
                      onClick={() =>
                        void post(
                          { kind: "reset-system-version", system: gate.system, value: choice },
                          gate.system
                        )
                      }
                      className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                        selection === choice
                          ? "bg-primary text-primary-foreground"
                          : "text-muted hover:bg-background hover:text-foreground"
                      }`}
                    >
                      {choice}
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-body-sm text-muted">{gate.desc}</p>
              <p className="mt-2 text-body-sm text-muted">
                Next reset: {selection}. Changing this selection does not switch the running world.
              </p>
              {!v2Ready ? (
                <p className="mt-2 text-body-sm text-muted">
                  v2 is staged and cannot be enabled until this system is fully wired and verified.
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="mb-2 grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
        {/* NPP autonomy level selector */}
        <div className="min-w-0 rounded-lg border border-card-border bg-background/40 p-3">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body font-semibold">NPP autonomy</span>
              <DefaultBadge />
            </div>
            <span className="text-body-sm font-medium text-muted">
              {state.nppAutonomyLevel === "off" ? "Off" : state.nppAutonomyLevel}
            </span>
          </div>
          <p className="mb-2 text-body-sm text-muted">
            {NPP_LEVEL_AXIS_NOTE}{" "}
            {isRetiredAutonomyLevel(state.nppAutonomyLevel)
              ? `This world uses retired legacy tier ${state.nppAutonomyLevel} (recommended equivalent: ${normalizeSelectableAutonomyLevel(state.nppAutonomyLevel)}).`
              : NPP_LEVELS.find((l) => l.value === state.nppAutonomyLevel)?.blurb}
          </p>
          <div className="inline-flex flex-wrap gap-1 rounded-lg border border-card-border bg-card p-1">
            {NPP_LEVELS.map((lvl) => {
              const active = state.nppAutonomyLevel === lvl.value;
              return (
                <button
                  key={lvl.value}
                  type="button"
                  disabled={savingKey === "level"}
                  title={`${lvl.label}: ${lvl.blurb}`}
                  aria-label={lvl.label}
                  aria-pressed={active}
                  onClick={() => void post({ kind: "level", value: lvl.value }, "level")}
                  className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:bg-background hover:text-foreground"
                  }`}
                >
                  {lvl.value === "off" ? "Off" : lvl.value}
                </button>
              );
            })}
          </div>
          <details className="mt-2 border-t border-card-border pt-2">
            <summary className="cursor-pointer text-body-sm font-medium text-muted">
              Autonomy level reference
            </summary>
            <ul className="mt-2 space-y-2">
              {NPP_LEVELS.map((lvl) => (
                <li key={lvl.value} className="text-body-sm leading-relaxed">
                  <span
                    className={`block font-semibold ${
                      state.nppAutonomyLevel === lvl.value ? "text-primary" : "text-foreground"
                    }`}
                  >
                    {lvl.label}
                  </span>
                  <span className="text-muted">{lvl.blurb}</span>
                </li>
              ))}
            </ul>
          </details>
        </div>

        <div className="min-w-0 rounded-lg border border-card-border bg-background/40 p-3">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-semibold">NPP foreign policy</span>
            <span className="text-body-sm font-medium text-muted">
              {
                NPP_FOREIGN_POLICY_MODES.find((mode) => mode.value === state.nppForeignPolicyMode)
                  ?.label
              }
            </span>
          </div>
          <p className="mb-2 text-body-sm text-muted">
            Defaults to shadow when absent. Active mode can cast organization votes, table
            diplomacy, aid allies, support alliance war entry, impose embargoes, and introduce
            tariff bills.
          </p>
          <div className="inline-flex flex-wrap gap-1 rounded-lg border border-card-border bg-card p-1">
            {NPP_FOREIGN_POLICY_MODES.map((mode) => {
              const active = state.nppForeignPolicyMode === mode.value;
              return (
                <button
                  key={mode.value}
                  type="button"
                  disabled={savingKey === "foreign-policy-mode"}
                  title={mode.blurb}
                  onClick={() =>
                    void post(
                      { kind: "foreign-policy-mode", value: mode.value },
                      "foreign-policy-mode"
                    )
                  }
                  className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:bg-background hover:text-foreground"
                  }`}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 border-t border-card-border pt-2 text-body-sm leading-relaxed text-muted">
            {
              NPP_FOREIGN_POLICY_MODES.find((mode) => mode.value === state.nppForeignPolicyMode)
                ?.blurb
            }
          </p>
          <div className="mt-2 border-t border-card-border pt-2">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-body-sm font-semibold">Active capability stage</span>
              <span className="text-body-sm font-medium text-muted">
                {
                  NPP_FOREIGN_POLICY_STAGES.find(
                    (stage) => stage.value === state.nppForeignPolicyStage
                  )?.label
                }
              </span>
            </div>
            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-card-border bg-card p-1">
              {NPP_FOREIGN_POLICY_STAGES.map((stage) => {
                const active = state.nppForeignPolicyStage === stage.value;
                return (
                  <button
                    key={stage.value}
                    type="button"
                    disabled={savingKey === "foreign-policy-stage"}
                    title={stage.blurb}
                    onClick={() =>
                      void post(
                        { kind: "foreign-policy-stage", value: stage.value },
                        "foreign-policy-stage"
                      )
                    }
                    className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                      active
                        ? "bg-primary text-primary-foreground"
                        : "text-muted hover:bg-background hover:text-foreground"
                    }`}
                  >
                    {stage.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-body-sm leading-relaxed text-muted">
              {
                NPP_FOREIGN_POLICY_STAGES.find(
                  (stage) => stage.value === state.nppForeignPolicyStage
                )?.blurb
              }
            </p>
          </div>
        </div>

        <div className="min-w-0 rounded-lg border border-card-border bg-background/40 p-3">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body font-semibold">NPP entry viability</span>
              <DefaultBadge />
            </div>
            <span className="text-body-sm font-medium text-muted">
              {
                NPP_ENTRY_VIABILITY_MODES.find((mode) => mode.value === state.nppEntryViabilityMode)
                  ?.label
              }
            </span>
          </div>
          <p className="mb-2 text-body-sm text-muted">
            Safety rollout for autonomous mine founding. Observe is the seed and legacy-world
            default, so deployment cannot reject a placement until an admin explicitly promotes it.
          </p>
          <div className="inline-flex flex-wrap gap-1 rounded-lg border border-card-border bg-card p-1">
            {NPP_ENTRY_VIABILITY_MODES.map((mode) => {
              const active = state.nppEntryViabilityMode === mode.value;
              return (
                <button
                  key={mode.value}
                  type="button"
                  disabled={savingKey === "npp-entry-viability-mode"}
                  title={mode.blurb}
                  onClick={() =>
                    void post(
                      { kind: "npp-entry-viability-mode", value: mode.value },
                      "npp-entry-viability-mode"
                    )
                  }
                  className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:bg-background hover:text-foreground"
                  }`}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>
          <p className="mt-2 border-t border-card-border pt-2 text-body-sm leading-relaxed text-muted">
            {
              NPP_ENTRY_VIABILITY_MODES.find((mode) => mode.value === state.nppEntryViabilityMode)
                ?.blurb
            }
          </p>
        </div>

        {/* Market configuration flags (gameConfig) */}
        {/* Command economy — gameConfig flags via /api/admin/config/market (not /feature-gates). */}
        <div className="min-w-0 rounded-lg border border-card-border bg-background/40 p-3">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body font-semibold">
                Command economy (USSR/China planned regime)
              </span>
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider"
                style={{
                  background: commandEconomyEnabled
                    ? "rgba(34,197,94,0.15)"
                    : "rgba(148,163,184,0.15)",
                  color: commandEconomyEnabled ? "var(--success)" : "var(--muted)",
                }}
              >
                {commandEconomyEnabled ? "On" : "Off"}
              </span>
            </div>
            <button
              type="button"
              disabled={savingKey === "commandEconomyEnabled"}
              onClick={() =>
                void patchMarketFlags(
                  { commandEconomyEnabled: !commandEconomyEnabled },
                  "commandEconomyEnabled"
                )
              }
              className={`shrink-0 rounded-md border px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                commandEconomyEnabled
                  ? "border-destructive/40 bg-destructive/5 text-destructive hover:bg-destructive/10"
                  : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
              }`}
            >
              {savingKey === "commandEconomyEnabled"
                ? "…"
                : commandEconomyEnabled
                  ? "Disable"
                  : "Enable"}
            </button>
          </div>
          <p className="mb-2 text-body-sm text-muted">
            Fixed non-convertible currencies, administered prices, shortage/overhang, second
            economy. Set from the era on every bootstrap.
          </p>
          <label className="block text-body-sm text-muted">
            <span className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span>Second-economy tolerance</span>
              <span className="font-semibold text-foreground tabular-nums">
                {commandEconomyTolerance.toFixed(2)}
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={commandEconomyTolerance}
              disabled={savingKey === "commandEconomyTolerance" || !commandEconomyEnabled}
              onChange={(e) => setCommandEconomyTolerance(Number(e.target.value))}
              onPointerUp={(e) => {
                const next = Number((e.target as HTMLInputElement).value);
                void patchMarketFlags(
                  { commandEconomySecondEconomyTolerance: next },
                  "commandEconomyTolerance"
                );
              }}
              className="mt-1 w-full accent-[var(--primary)] disabled:opacity-50"
            />
            <span className="mt-1 flex justify-between text-body-sm text-muted">
              <span>0 — full repression</span>
              <span>1 — tolerated</span>
            </span>
          </label>
        </div>

        {/* Retail V2: gameConfig flag via /api/admin/config/market (shared with Economy -> Market). */}
        <div className="rounded-lg border border-card-border bg-background/40 p-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-body font-semibold">Retail V2</span>
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider"
                style={{
                  background: retailV2Enabled ? "rgba(34,197,94,0.15)" : "rgba(148,163,184,0.15)",
                  color: retailV2Enabled ? "var(--success)" : "var(--muted)",
                }}
              >
                {retailV2Enabled ? "On" : "Off"}
              </span>
            </div>
            <button
              type="button"
              disabled={savingKey === "retailV2Enabled"}
              onClick={() =>
                void patchMarketFlags({ retailV2Enabled: !retailV2Enabled }, "retailV2Enabled")
              }
              className={`shrink-0 rounded-md border px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                retailV2Enabled
                  ? "border-destructive/40 bg-destructive/5 text-destructive hover:bg-destructive/10"
                  : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
              }`}
            >
              {savingKey === "retailV2Enabled" ? "…" : retailV2Enabled ? "Disable" : "Enable"}
            </button>
          </div>
          <p className="text-body-sm text-muted">
            Stock-holding retail stores with 1-turn restock lag, format-specific inputs and freight
            pull, specialist vs generalist trade-offs, single-industry discount, and routed consumer
            wholesale pool. Defaults off on every world; enable in sandbox for testing.
          </p>
        </div>

        {/* US FOMC committee */}
        <div className="rounded-lg border border-card-border bg-background/40 p-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-body font-semibold">US FOMC rate committee</span>
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider"
                style={{
                  background: fomcEnabled ? "rgba(34,197,94,0.15)" : "rgba(148,163,184,0.15)",
                  color: fomcEnabled ? "var(--success)" : "var(--muted)",
                }}
              >
                {fomcEnabled ? "On" : "Off"}
              </span>
            </div>
            <button
              type="button"
              disabled={savingKey === "fomcEnabled"}
              onClick={() => void patchMarketFlags({ fomcEnabled: !fomcEnabled }, "fomcEnabled")}
              className={`shrink-0 rounded-md border px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                fomcEnabled
                  ? "border-destructive/40 bg-destructive/5 text-destructive hover:bg-destructive/10"
                  : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
              }`}
            >
              {savingKey === "fomcEnabled" ? "…" : fomcEnabled ? "Disable" : "Enable"}
            </button>
          </div>
          <p className="text-body-sm text-muted">
            When off, the Federal Chair sets the prime rate directly under the same cooldown, delta
            limits and per-term budget. Board seats and nominations remain for chair confirmation.
          </p>
        </div>

        {/* Bond pool deposit allocation */}
        <div className="rounded-lg border border-card-border bg-background/40 p-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body font-semibold">Bond pool deposit allocation</span>
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider"
                style={{
                  background: bondPoolDepositAllocationEnabled
                    ? "rgba(34,197,94,0.15)"
                    : "rgba(148,163,184,0.15)",
                  color: bondPoolDepositAllocationEnabled ? "var(--success)" : "var(--muted)",
                }}
              >
                {bondPoolDepositAllocationEnabled ? "On" : "Off"}
              </span>
              <DefaultBadge />
            </div>
            <button
              type="button"
              disabled={savingKey === "bondPoolDepositAllocationEnabled"}
              onClick={() =>
                void patchMarketFlags(
                  { bondPoolDepositAllocationEnabled: !bondPoolDepositAllocationEnabled },
                  "bondPoolDepositAllocationEnabled"
                )
              }
              className={`shrink-0 rounded-md border px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                bondPoolDepositAllocationEnabled
                  ? "border-destructive/40 bg-destructive/5 text-destructive hover:bg-destructive/10"
                  : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
              }`}
            >
              {savingKey === "bondPoolDepositAllocationEnabled"
                ? "…"
                : bondPoolDepositAllocationEnabled
                  ? "Disable"
                  : "Enable"}
            </button>
          </div>
          <p className="text-body-sm text-muted">
            Scales each currency bond market pool toward 10% of M2 via conserved two-way transfers
            from same-currency external deposits (zero money creation, capped at 25% of M2 with a
            50% depositor reserve floor). Enabled on fresh worlds; opt-in on existing worlds.
          </p>
        </div>
      </div>

      {/* Boolean gates */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {BOOLEAN_GATES.map((gate) => {
          const on = state.booleans[gate.key] === true;
          const saving = savingKey === gate.key;
          return (
            <div
              key={gate.key}
              className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-background/40 p-3"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-body font-medium">{gate.label}</span>
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-body-sm font-semibold uppercase tracking-wider"
                    style={{
                      background: on ? "rgba(34,197,94,0.15)" : "rgba(148,163,184,0.15)",
                      color: on ? "var(--success)" : "var(--muted)",
                    }}
                  >
                    {on ? "On" : "Off"}
                  </span>
                  {isDefaultOn(gate.key) ? <DefaultBadge /> : null}
                </div>
                <p className="truncate text-body-sm text-muted" title={gate.desc}>
                  {gate.desc}
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void post({ kind: "boolean", key: gate.key, value: !on }, gate.key)}
                className={`shrink-0 rounded-md border px-3 py-1.5 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                  on
                    ? "border-destructive/40 bg-destructive/5 text-destructive hover:bg-destructive/10"
                    : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20"
                }`}
              >
                {saving ? "…" : on ? "Disable" : "Enable"}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
