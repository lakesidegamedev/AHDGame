"use client";

/**
 * Leader-only diagnostic tab, fed by the gated /regime/leader route. A 403
 * renders an empty state; the public Regime Stability panel is the
 * non-leader fallback.
 */
import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import { RegimeChangeHistory } from "./RegimeChangeHistory";
import { AdvisoryStrip, type CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import { Badge } from "@/components/ui/Badge";
import { governmentSystemLabel } from "@/lib/military/peaceTerm";
import { pillClass } from "@/components/ui/selectedState";
import { formatScore } from "@/lib/ui/numbers";
import { toneText } from "@/lib/ui/tone";

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatDwellSummary(dwell: {
  stage1: number;
  stage2: { sustained: number };
  stage3: number;
  stage4: number;
}): string {
  const parts = [
    dwell.stage1 > 0 ? `Discontent ${dwell.stage1}t` : null,
    dwell.stage2.sustained > 0 ? `Unrest ${dwell.stage2.sustained}t` : null,
    dwell.stage3 > 0 ? `Faction split ${dwell.stage3}t` : null,
    dwell.stage4 > 0 ? `Collapse ${dwell.stage4}t` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `Active timers: ${parts.join(" · ")}` : "No instability timers active";
}

interface Scalars {
  popularLegitimacy: number;
  popularBand: string;
  partyConfidence: number;
  confidenceBand: string;
}

interface ActiveDecision {
  id: string;
  kind: string;
  offeredAtTurn: number;
  expiresAtTurn: number;
  payload: Record<string, unknown>;
  options: { id: string; label: string; description: string }[];
}

interface ConventionState {
  phase: "announced" | "draft" | "ratification";
  announcedAtTurn: number;
  draftDeadlineTurn: number;
  targetSystem?: string;
  legacyReservation: number;
  electionDelayTurns: number;
}

interface ConventionDraftOptions {
  /** Government types this country's convention may adopt. */
  targets: string[];
  electionDelays: number[];
  legacyReservationMax: number;
  defaults: { legacyReservation: number; electionDelayTurns: number };
}

interface ConventionDraft {
  targetSystem: string;
  legacyReservation: number;
  electionDelayTurns: number;
}

interface Transition {
  turn: number;
  from: string;
  to: string;
  reason: string;
  at: string;
}

interface ScalarHistoryEntry {
  turn: number;
  previous: number;
  next: number;
  delta: number;
  reason: string;
}

interface BannedParty {
  sequentialId: number;
  name: string;
  abbreviation?: string;
  /** Turn this party's own legalize cooldown ends, when it is still running. */
  legalizeCooldownUntil?: number;
}

interface LeaderRegimeData {
  countryId: string;
  currentTurn: number;
  governmentType: string;
  scalars: Scalars;
  history: {
    popularLegitimacy: ScalarHistoryEntry[];
    partyConfidence: ScalarHistoryEntry[];
  };
  projection: { popularLegitimacy: number[]; partyConfidence: number[] } | null;
  stage: string;
  dwellCounters: {
    stage1: number;
    stage2: { sustained: number; cumulativeIn168: number };
    stage3: number;
    stage4: number;
  };
  activeDecision: ActiveDecision | null;
  convention: ConventionState | null;
  conventionInProgress: boolean;
  conventionDraftOptions?: ConventionDraftOptions;
  transitionHistory: Transition[];
  reformAvailability: Record<string, { available: boolean; cooldownUntil?: number; note?: string }>;
  bannedParties: BannedParty[];
  pendingReformDiscount: { turn: number; multiplier: number } | null;
}

interface Props {
  countryCode: string;
}

const STAGE_LABEL: Record<string, string> = {
  stable: "Stable",
  discontent: "Discontent",
  crisis: "Crisis",
  internalChallenge: "Internal challenge",
  collapse: "Collapse",
};

interface StageVisual {
  /** Banner + accent border colors. */
  borderClass: string;
  bgClass: string;
  textClass: string;
  /** Short blurb shown under the banner title. */
  blurb: string;
}

const STAGE_VISUALS: Record<string, StageVisual> = {
  stable: {
    borderClass: "border-success/40",
    bgClass: "bg-success/5",
    textClass: "text-success",
    blurb:
      "No active threat. Popular legitimacy is healthy and the party is steady. Leadership has room to spend political capital on reforms.",
  },
  discontent: {
    borderClass: "border-warning/40",
    bgClass: "bg-warning/5",
    textClass: "text-warning",
    blurb:
      "Public discontent has been building for at least 12 turns. Respond using the crisis decision below: Acknowledge, Crack down, or Ignore.",
  },
  crisis: {
    borderClass: "border-warning/60",
    bgClass: "bg-warning/10",
    textClass: "text-warning",
    blurb:
      "Mass unrest. Popular legitimacy has stayed at or below 35 for 36+ consecutive turns or 48+ turns over a 168-turn window. Resolve the unrest decision below to avoid deepening internal fractures.",
  },
  internalChallenge: {
    borderClass: "border-error/40",
    bgClass: "bg-error/5",
    textClass: "text-error",
    blurb:
      "Intra-party confidence has fallen below 15, causing an approved opposition faction to split off. This leadership challenge decision is the last off-ramp before regime collapse.",
  },
  collapse: {
    borderClass: "border-error/60",
    bgClass: "bg-error/10",
    textClass: "text-error",
    blurb:
      "Regime in collapse. Stage 4 triggers once popular legitimacy remains below 15 for 72 turns. Only the collapse decision remains: Resist or Accept a peaceful transition. Constitutional conventions can no longer be called.",
  },
};

const REFORM_LABEL: Record<string, string> = {
  legalizeParty: "Legalize a banned party",
  reduceVoteMultipliers: "Reduce vote multipliers",
  holdHonestByElection: "Hold an honest by-election",
  anticorruptionPurge: "Anti-corruption purge",
  constitutionalAmendment: "Constitutional amendment (one-time)",
};

const DECISION_LABEL: Record<string, string> = {
  "stage1.addressDiscontent": "Address public discontent",
  "stage2.respondToUnrest": "Respond to mass unrest",
  "stage3.respondToFactionSplit": "Respond to faction split",
  "stage4.faceCollapse": "Face the collapse",
  "convention.draft": "Submit convention draft",
};

/**
 * Costs / gains / cooldowns for the expandable reform-action panels.
 * Mirrors the constants in `src/lib/onePartyState/reformActions.ts`.
 */
interface ReformMeta {
  description: string;
  intraCost: number; // negative = drains intra-party confidence
  popularGain: number;
  boostPerTurn?: number;
  boostDurationTurns?: number;
  cooldownTurns: number | "one-time";
  notes?: string;
}

const REFORM_META: Record<string, ReformMeta> = {
  legalizeParty: {
    description:
      "Restores a chosen banned party to approved status. Party hardliners treat this as a major concession; the public views it as a meaningful political opening. Each party carries its own cooldown.",
    intraCost: -6,
    popularGain: 8,
    boostPerTurn: 0.2,
    boostDurationTurns: 120,
    cooldownTurns: 168,
  },
  reduceVoteMultipliers: {
    description:
      "Steps the ruling party vote-weight multiplier down one rung (3.0 -> 2.0 -> 1.5 -> 1.0), stopping once equal 1.0 weighting is reached.",
    intraCost: -4,
    popularGain: 4,
    boostPerTurn: 0.15,
    boostDurationTurns: 96,
    cooldownTurns: 240,
  },
  holdHonestByElection: {
    description:
      "Guarantees equal 1.0x vote weighting across every party status for the next scheduled election.",
    intraCost: -3,
    popularGain: 5,
    cooldownTurns: 96,
  },
  anticorruptionPurge: {
    description:
      "Targeted anti-corruption purge that lifts popular legitimacy without triggering repression backlash, though it still costs intra-party confidence.",
    intraCost: -2,
    popularGain: 3,
    cooldownTurns: 72,
    notes: "Exempt from popular crackdown penalties.",
  },
  constitutionalAmendment: {
    description:
      "Major one-time reform. Permanently lowers future leadership-renewal confidence boosts from +5 to +2 in exchange for a large legitimacy gain. Cannot be undone.",
    intraCost: -8,
    popularGain: 12,
    boostPerTurn: 0.3,
    boostDurationTurns: 240,
    cooldownTurns: "one-time",
    notes: "Future leader renewals grant +2 intra-party confidence instead of +5.",
  },
};

function fmtCost(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`;
}

export function RegimeHealthTab({ countryCode }: Props) {
  const [data, setData] = useState<LeaderRegimeData | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "forbidden" | "error">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [expandedAction, setExpandedAction] = useState<string | null>(null);
  /** Picker state for decision options that need a bannedPartyId payload. */
  const [selectedBannedParty, setSelectedBannedParty] = useState<number | "">("");
  /** Banned party picked for the legalize reform. */
  const [legalizePartyId, setLegalizePartyId] = useState<number | "">("");

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/country/${countryCode}/regime/leader`);
      if (res.status === 403) {
        setStatus("forbidden");
        return;
      }
      if (!res.ok) {
        setStatus("error");
        return;
      }
      const body = (await res.json()) as LeaderRegimeData;
      setData(body);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, [countryCode]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void refresh();
    });
    return () => {
      active = false;
    };
  }, [refresh]);

  async function resolveDecision(
    optionId: string,
    payload?: Record<string, unknown>
  ): Promise<void> {
    if (!data?.activeDecision) return;
    setBusy(`decision:${optionId}`);
    setErr(null);
    try {
      const res = await fetch(
        `/api/country/${countryCode}/regime/decision/${data.activeDecision.id}/resolve`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ optionId, payload }),
        }
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(apiErrorText(body, `Submission failed (${res.status})`));
      } else {
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  /** Resolves true when the reform went through. */
  async function triggerReform(action: string, body?: Record<string, unknown>): Promise<boolean> {
    setBusy(`reform:${action}`);
    setErr(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/reform/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(apiErrorText(errBody, `Reform action failed (${res.status})`));
        return false;
      }
      await refresh();
      return true;
    } finally {
      setBusy(null);
    }
  }

  async function announceConvention(): Promise<void> {
    setBusy("convention:announce");
    setErr(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/convention/announce`, {
        method: "POST",
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(apiErrorText(errBody, `Announce failed (${res.status})`));
      } else {
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function submitConventionDraft(draft: ConventionDraft): Promise<void> {
    setBusy("convention:draft");
    setErr(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/convention/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(apiErrorText(errBody, `Draft submission failed (${res.status})`));
      } else {
        await refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  if (status === "loading") {
    return (
      <div
        className="rounded-lg border border-card-border bg-card p-4"
        data-testid="regime-health-loading"
      >
        <p className="text-body text-muted">Loading regime diagnostics…</p>
      </div>
    );
  }
  if (status === "forbidden") {
    return (
      <div
        className="rounded-lg border border-card-border bg-card p-4"
        data-testid="regime-health-forbidden"
      >
        <p className="text-body text-muted">
          Regime diagnostics are visible only to the sitting head of government. The public Regime
          Stability panel on the country overview is the public view.
        </p>
      </div>
    );
  }
  if (status === "error" || !data) {
    return (
      <div
        className="rounded-lg border border-card-border bg-card p-4"
        data-testid="regime-health-error"
      >
        <p className="text-body text-error">Failed to load regime diagnostics.</p>
      </div>
    );
  }
  if (data.governmentType !== "onePartyState") {
    return (
      <div
        className="rounded-lg border border-card-border bg-card p-4"
        data-testid="regime-health-na"
      >
        <p className="text-body text-muted">
          This country is no longer a one-party state. Regime mechanics no longer apply.
        </p>
      </div>
    );
  }

  const stageVisual = STAGE_VISUALS[data.stage] ?? STAGE_VISUALS.stable;
  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const regimeAdvisories: CountryAdvisoryItem[] = [];
  if (data.activeDecision) {
    const turnsLeft = Math.max(0, data.activeDecision.expiresAtTurn - data.currentTurn);
    regimeAdvisories.push({
      id: "active-decision",
      tag: "Crisis",
      tone: "error",
      summary: `Decision required before turn ${data.activeDecision.expiresAtTurn} (${turnsLeft} ${turnsLeft === 1 ? "turn" : "turns"} left).`,
      detail:
        "Cracking down, conceding, or holding steady each carry distinct strategic trade-offs.",
      actionLabel: "Review decision →",
      onAction: () => scrollToSection("regime-decision"),
    });
  }
  if (data.pendingReformDiscount && data.pendingReformDiscount.turn === data.currentTurn) {
    regimeAdvisories.push({
      id: "reform-discount",
      tag: "Discount",
      tone: "success",
      summary: "Half-cost reform window active this turn.",
      detail: "Intra-party cost is halved if you choose to run a reform now.",
      actionLabel: "View reforms →",
      onAction: () => scrollToSection("regime-reforms"),
    });
  }
  if (
    !data.activeDecision &&
    (data.stage !== "stable" ||
      data.scalars.popularLegitimacy < 40 ||
      data.scalars.partyConfidence < 40)
  ) {
    const highStage = data.stage === "crisis" || data.stage === "internalChallenge";
    regimeAdvisories.push({
      id: "regime-stability",
      tag: "Stability",
      tone: "warning",
      summary: `Legitimacy ${formatScore(data.scalars.popularLegitimacy, 1)} · party confidence ${formatScore(data.scalars.partyConfidence, 1)} (${STAGE_LABEL[data.stage] ?? data.stage}).`,
      detail: highStage
        ? "Optional: weigh targeted reforms or a voluntary constitutional transition."
        : "Optional: review available reforms if you want to raise standing.",
      actionLabel: highStage ? "Transition options →" : "View reforms →",
      onAction: () => scrollToSection(highStage ? "regime-convention" : "regime-reforms"),
    });
  }

  return (
    <div className="space-y-4" data-testid="regime-health-tab">
      {err && (
        <div
          className="rounded border border-error/40 bg-error/5 p-3 text-body text-error"
          data-testid="regime-health-error-banner"
        >
          {err}
        </div>
      )}

      {/* Compact section jump strip so the long diagnostic view stays scannable */}
      <nav
        aria-label="Regime health sections"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-card-border pb-2 text-body-sm text-muted"
      >
        <a href="#regime-overview" className="hover:text-foreground">
          Overview &amp; crisis
        </a>
        <a href="#regime-reforms" className="hover:text-foreground">
          Reforms
        </a>
        <a href="#regime-convention" className="hover:text-foreground">
          Constitutional transition
        </a>
      </nav>

      <AdvisoryStrip
        items={regimeAdvisories}
        title="Recommended focus"
        subtitle="Based on live regime state — optional depending on strategy"
      />

      {/* Stage banner */}
      <section
        id="regime-overview"
        className={`scroll-mt-4 rounded-xl border ${stageVisual.borderClass} ${stageVisual.bgClass} p-5 shadow-card`}
        data-testid="regime-stage-banner"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className={`text-heading font-bold ${stageVisual.textClass}`}>
            Stage: {STAGE_LABEL[data.stage] ?? data.stage}
          </h2>
          <span className="rounded-md border border-card-border bg-card/70 px-2.5 py-0.5 text-body-sm tabular-nums text-muted">
            {formatDwellSummary(data.dwellCounters)}
          </span>
        </div>
        <p className="mt-1.5 text-body-sm text-foreground/85">{stageVisual.blurb}</p>
      </section>

      {/* Legitimacy & party standing + history + projection */}
      <section
        className={`rounded-xl border ${stageVisual.borderClass} bg-card p-5 shadow-card`}
        data-testid="regime-scalars"
      >
        <h3 className="text-body-lg font-semibold text-foreground">
          Legitimacy &amp; party standing
        </h3>
        <dl className="mt-3 grid gap-4 sm:grid-cols-2">
          <ScalarCard
            label="Popular legitimacy"
            value={data.scalars.popularLegitimacy}
            band={data.scalars.popularBand}
            history={data.history.popularLegitimacy}
            projection={data.projection?.popularLegitimacy ?? null}
            currentTurn={data.currentTurn}
            tone="success"
            testId="regime-popular"
          />
          <ScalarCard
            label="Intra-party confidence"
            value={data.scalars.partyConfidence}
            band={data.scalars.confidenceBand}
            history={data.history.partyConfidence}
            projection={data.projection?.partyConfidence ?? null}
            currentTurn={data.currentTurn}
            tone="info"
            testId="regime-confidence"
          />
        </dl>
        {data.projection && (
          <p className="mt-3 text-body-sm text-muted">
            Solid line: last {Math.min(data.history.popularLegitimacy.length, 24)} turns of history.
            Dashed line: 48-turn projection from current economy and active modifiers.
          </p>
        )}
      </section>

      {/* Active decision */}
      {data.activeDecision && (
        <section
          id="regime-decision"
          className="scroll-mt-4 rounded-xl border border-warning/40 bg-warning/5 p-5 shadow-card"
          data-testid="regime-active-decision"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <h3 className="text-body-lg font-semibold text-foreground">
              {DECISION_LABEL[data.activeDecision.kind] ?? data.activeDecision.kind}
            </h3>
            <span className="text-body-sm text-muted">
              expires turn {data.activeDecision.expiresAtTurn}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {data.activeDecision.options.map((o) => {
              if (o.id === "selectiveConcession") {
                const hasBanned = data.bannedParties.length > 0;
                const disabled = busy !== null || !hasBanned || selectedBannedParty === "";
                return (
                  <div
                    key={o.id}
                    className="rounded-lg border border-card-border bg-card p-3.5 text-body"
                    data-testid={`regime-option-${o.id}`}
                  >
                    <div className="font-medium text-foreground">{o.label}</div>
                    <div className="mt-1 text-body-sm text-muted">{o.description}</div>
                    {hasBanned ? (
                      <div className="mt-2.5 flex items-center gap-2">
                        <select
                          value={selectedBannedParty}
                          onChange={(e) =>
                            setSelectedBannedParty(
                              e.target.value === "" ? "" : Number(e.target.value)
                            )
                          }
                          className="flex-1 rounded-lg border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                          data-testid="regime-selective-concession-picker"
                        >
                          <option value="">Pick a banned party…</option>
                          {data.bannedParties.map((p) => (
                            <option key={p.sequentialId} value={p.sequentialId}>
                              {p.name}
                              {p.abbreviation ? ` (${p.abbreviation})` : ""}
                            </option>
                          ))}
                        </select>
                        <button
                          disabled={disabled}
                          onClick={() =>
                            void resolveDecision(o.id, {
                              ...data.activeDecision?.payload,
                              bannedPartyId: Number(selectedBannedParty),
                            })
                          }
                          className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-body-sm font-medium text-warning hover:bg-warning/20 disabled:cursor-not-allowed disabled:opacity-40"
                          data-testid="regime-selective-concession-confirm"
                        >
                          Legalize
                        </button>
                      </div>
                    ) : (
                      <p
                        className="mt-2 text-body-sm italic text-muted"
                        data-testid="regime-selective-concession-empty"
                      >
                        No banned parties to legalize; option unavailable.
                      </p>
                    )}
                  </div>
                );
              }
              return (
                <button
                  key={o.id}
                  disabled={busy !== null}
                  onClick={() => void resolveDecision(o.id, data.activeDecision?.payload)}
                  className="rounded-lg border border-card-border bg-card p-3.5 text-left text-body transition-colors hover:border-primary/40 hover:bg-card-elevated/60 disabled:opacity-50"
                  data-testid={`regime-option-${o.id}`}
                >
                  <div className="font-medium text-foreground">{o.label}</div>
                  <div className="mt-1 text-body-sm text-muted">{o.description}</div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Reform actions */}
      <section
        id="regime-reforms"
        className="scroll-mt-4 rounded-xl border border-card-border bg-card p-5 shadow-card"
        data-testid="regime-reform-actions"
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-body-lg font-semibold text-foreground">Liberalization reforms</h3>
          {data.pendingReformDiscount && data.pendingReformDiscount.turn === data.currentTurn && (
            <span
              className="rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 text-body-sm font-medium text-success"
              data-testid="regime-discount-flag"
            >
              Half-cost discount available this turn
            </span>
          )}
        </div>
        <div className="space-y-1">
          {Object.keys(REFORM_LABEL).map((action) => {
            const avail = data.reformAvailability[action];
            const onCooldown = avail && !avail.available && avail.cooldownUntil !== undefined;
            const isPerParty = action === "legalizeParty";
            const isExpanded = expandedAction === action;
            const meta = REFORM_META[action];
            const legalizeTarget = isPerParty
              ? data.bannedParties.find((p) => p.sequentialId === legalizePartyId)
              : undefined;
            const perPartyReady =
              !isPerParty ||
              (legalizeTarget !== undefined && legalizeTarget.legalizeCooldownUntil === undefined);
            return (
              <div key={action} className="rounded border border-card-border/60 bg-background/30">
                <div className="flex items-center justify-between gap-3 p-2">
                  <button
                    type="button"
                    onClick={() => {
                      setErr(null);
                      setExpandedAction(isExpanded ? null : action);
                    }}
                    className="flex flex-1 items-center gap-2 text-left text-body text-foreground hover:text-primary"
                    aria-expanded={isExpanded}
                    data-testid={`regime-reform-toggle-${action}`}
                  >
                    <span
                      className={`inline-block w-3 text-muted transition-transform ${isExpanded ? "rotate-90" : ""}`}
                      aria-hidden
                    >
                      ▸
                    </span>
                    <span>{REFORM_LABEL[action]}</span>
                  </button>
                  <div className="flex items-center gap-2">
                    {onCooldown && (
                      <span
                        className="text-body-sm text-muted"
                        data-testid={`regime-reform-cooldown-${action}`}
                      >
                        cooldown until turn {avail.cooldownUntil}
                      </span>
                    )}
                    {avail?.note && !meta && (
                      <span className="text-body-sm text-muted">{avail.note}</span>
                    )}
                    <button
                      disabled={!avail?.available || busy !== null || !perPartyReady}
                      onClick={() => {
                        if (isPerParty) {
                          if (!legalizeTarget) return;
                          void triggerReform(action, {
                            partyId: legalizeTarget.sequentialId,
                          }).then((ok) => {
                            if (ok) setLegalizePartyId("");
                          });
                        } else {
                          void triggerReform(action);
                        }
                      }}
                      className="rounded border border-card-border bg-card px-3 py-1 text-body-sm hover:bg-card/80 disabled:opacity-40 disabled:cursor-not-allowed"
                      data-testid={`regime-reform-${action}`}
                    >
                      Trigger
                    </button>
                  </div>
                </div>
                {isPerParty && (
                  <div className="border-t border-card-border/40 px-2.5 py-1.5 text-body-sm">
                    {data.bannedParties.length > 0 ? (
                      <label className="flex flex-wrap items-center gap-2">
                        <span className="shrink-0 text-muted">Target party</span>
                        <select
                          value={legalizePartyId}
                          onChange={(e) =>
                            setLegalizePartyId(e.target.value === "" ? "" : Number(e.target.value))
                          }
                          disabled={busy !== null}
                          className="min-w-0 flex-1 rounded border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                          data-testid="regime-legalize-party-picker"
                        >
                          <option value="">Pick a banned party…</option>
                          {data.bannedParties.map((p) => (
                            <option
                              key={p.sequentialId}
                              value={p.sequentialId}
                              disabled={p.legalizeCooldownUntil !== undefined}
                            >
                              {p.name}
                              {p.abbreviation ? ` (${p.abbreviation})` : ""}
                              {p.legalizeCooldownUntil !== undefined
                                ? `, cooldown until turn ${p.legalizeCooldownUntil}`
                                : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <p className="text-muted">No party is banned right now.</p>
                    )}
                  </div>
                )}
                {isExpanded && meta && (
                  <div
                    className="border-t border-card-border/40 bg-card/40 p-3 text-body-sm"
                    data-testid={`regime-reform-detail-${action}`}
                  >
                    <p className="text-foreground/90">{meta.description}</p>
                    <dl className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted">Intra-party cost</dt>
                        <dd className="tabular-nums text-foreground">{fmtCost(meta.intraCost)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted">Popular gain</dt>
                        <dd className="tabular-nums text-foreground">
                          {fmtCost(meta.popularGain)}
                        </dd>
                      </div>
                      {meta.boostPerTurn !== undefined && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-muted">Popular boost</dt>
                          <dd className="tabular-nums text-foreground">
                            +{meta.boostPerTurn}/turn × {meta.boostDurationTurns} turns
                          </dd>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted">Cooldown</dt>
                        <dd className="tabular-nums text-foreground">
                          {meta.cooldownTurns === "one-time"
                            ? "one-time use"
                            : `${meta.cooldownTurns} turns${isPerParty ? " per party" : ""}`}
                        </dd>
                      </div>
                    </dl>
                    {data.pendingReformDiscount &&
                      data.pendingReformDiscount.turn === data.currentTurn && (
                        <p className={`mt-2 ${toneText("gain")}`}>
                          Half-cost discount active: intra-party cost is{" "}
                          {Math.round(meta.intraCost * data.pendingReformDiscount.multiplier)} this
                          turn.
                        </p>
                      )}
                    {meta.notes && <p className="mt-2 text-muted">{meta.notes}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Convention */}
      <section
        id="regime-convention"
        className="scroll-mt-4 rounded-xl border border-card-border bg-card p-5"
        data-testid="regime-convention"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-body-lg font-semibold text-foreground">Constitutional convention</h3>
          <Badge color="warning" variant="subtle" className="text-body-sm">
            Major · Irreversible
          </Badge>
        </div>
        {!data.convention ? (
          <div className="mt-2 space-y-3 text-body-sm text-muted">
            <p>
              No convention in progress. A convention is the voluntary way out of the one-party
              state: you set the terms of the transition yourself instead of waiting for Stage 4 to
              force a collapse on worse terms.
            </p>
            <details className="rounded-lg border border-card-border/70 bg-background/40 px-3.5 py-2.5">
              <summary className="cursor-pointer font-medium text-foreground hover:text-primary">
                How a constitutional convention works
              </summary>
              <div className="mt-2 space-y-2">
                <ol className="list-decimal space-y-1 pl-5">
                  <li>
                    <strong className="text-foreground">Announce.</strong> Popular legitimacy +15,
                    intra-party confidence -10. The regime cannot collapse while the convention
                    sits, and you have 48 turns to submit a draft.
                  </li>
                  <li>
                    <strong className="text-foreground">Draft.</strong> Choose the new system of
                    government
                    {data.conventionDraftOptions && data.conventionDraftOptions.targets.length > 0
                      ? ` (${data.conventionDraftOptions.targets.map(governmentSystemLabel).join(" or ")})`
                      : ""}
                    , the share of the new legislature reserved for the ruling party (0 to{" "}
                    {data.conventionDraftOptions?.legacyReservationMax ?? 35}%), and how many turns
                    after the draft deadline the first election is held (
                    {(data.conventionDraftOptions?.electionDelays ?? [12, 24, 48]).join(", ")}).
                  </li>
                  <li>
                    <strong className="text-foreground">Ratify.</strong> Ratification starts at the
                    draft deadline. When the election delay runs out, the country converts: the
                    ruling party loses its vote weighting, every party&apos;s approved or banned
                    status is cleared, and a snap election is held.
                  </li>
                </ol>
                <p>
                  A convention with no draft by the deadline dissolves. It cannot be announced
                  during Stage 4 (collapse); only the Stage 4 decision is left then.
                </p>
              </div>
            </details>
            {data.conventionDraftOptions && (
              <p className="text-foreground/75">
                Defaults: <strong>{data.conventionDraftOptions.defaults.legacyReservation}%</strong>{" "}
                reserved, first election{" "}
                <strong>{data.conventionDraftOptions.defaults.electionDelayTurns} turns</strong>{" "}
                after the deadline. Both can be changed in the draft.
              </p>
            )}
            <button
              disabled={busy !== null || data.stage === "collapse"}
              onClick={() => void announceConvention()}
              className="rounded-md border border-warning/40 bg-warning/10 px-3.5 py-1.5 text-body font-medium text-warning transition-colors hover:bg-warning/20 disabled:cursor-not-allowed disabled:opacity-40"
              data-testid="regime-convention-announce"
            >
              Announce constitutional convention
            </button>
            {data.stage === "collapse" && (
              <p className={toneText("loss")}>
                Disabled: the regime is in Stage 4 (collapse). Resolve the Stage 4 decision instead.
              </p>
            )}
          </div>
        ) : (
          <ConventionStatus
            convention={data.convention}
            options={data.conventionDraftOptions ?? null}
            busy={busy !== null}
            onSubmitDraft={submitConventionDraft}
          />
        )}
      </section>

      {/* Recent transitions */}
      {data.transitionHistory.length > 0 && (
        <section
          className="rounded-xl border border-card-border bg-card p-5 shadow-card"
          data-testid="regime-transitions"
        >
          <h3 className="text-body-lg font-semibold text-foreground">Recent stage transitions</h3>
          <ul className="mt-2 space-y-1 text-body-sm text-muted">
            {data.transitionHistory.map((t, i) => (
              <li key={`${t.turn}-${i}`}>
                <span className="font-medium text-foreground">Turn {t.turn}:</span>{" "}
                {STAGE_LABEL[t.from] ?? t.from} → {STAGE_LABEL[t.to] ?? t.to}: {t.reason}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

// -- Scalar card with inline SVG sparkline -----------------------------------

interface ScalarCardProps {
  label: string;
  value: number;
  band: string;
  history: ScalarHistoryEntry[];
  projection: number[] | null;
  currentTurn: number;
  tone: "success" | "info";
  testId: string;
}

/**
 * Compact scalar tile with a 24-history + 48-projection sparkline.
 * Solid stroke for history, dashed for projection, vertical "now" tick
 * separating them. Y-axis covers 0-100 so the visual scale is shared
 * between scalars.
 */
const CONVENTION_PHASE_LABEL: Record<ConventionState["phase"], string> = {
  announced: "Drafting",
  draft: "Draft submitted",
  ratification: "Ratification",
};

/**
 * A live convention: the draft form while the draft window is open, then the
 * locked terms and the turn the new constitution takes effect.
 */
function ConventionStatus({
  convention,
  options,
  busy,
  onSubmitDraft,
}: {
  convention: ConventionState;
  options: ConventionDraftOptions | null;
  busy: boolean;
  onSubmitDraft: (draft: ConventionDraft) => Promise<void>;
}) {
  const electionTurn = convention.draftDeadlineTurn + convention.electionDelayTurns;
  return (
    <div className="mt-2 space-y-2 text-body-sm text-muted" data-testid="regime-convention-status">
      <p>
        Phase:{" "}
        <strong className="text-foreground">
          {CONVENTION_PHASE_LABEL[convention.phase] ?? convention.phase}
        </strong>{" "}
        · announced turn {convention.announcedAtTurn} · draft deadline turn{" "}
        {convention.draftDeadlineTurn}
      </p>
      {convention.phase === "announced" ? (
        options ? (
          <ConventionDraftForm
            convention={convention}
            options={options}
            busy={busy}
            onSubmit={onSubmitDraft}
          />
        ) : (
          <p>The draft form failed to load. Reload the page.</p>
        )
      ) : (
        <>
          <p>
            Draft:{" "}
            <strong className="text-foreground">
              {convention.targetSystem ? governmentSystemLabel(convention.targetSystem) : "unset"}
            </strong>
            , {convention.legacyReservation}% of the new legislature reserved for the ruling party,
            first election {convention.electionDelayTurns} turns after the deadline.
          </p>
          <p>
            {convention.phase === "draft"
              ? `Ratification starts on turn ${convention.draftDeadlineTurn}. `
              : "Ratification is under way. "}
            The country converts and calls its snap election on turn {electionTurn}.
          </p>
        </>
      )}
    </div>
  );
}

function ConventionDraftForm({
  convention,
  options,
  busy,
  onSubmit,
}: {
  convention: ConventionState;
  options: ConventionDraftOptions;
  busy: boolean;
  onSubmit: (draft: ConventionDraft) => Promise<void>;
}) {
  const [targetSystem, setTargetSystem] = useState(options.targets[0] ?? "");
  const [legacyReservation, setLegacyReservation] = useState(
    Math.min(Math.max(convention.legacyReservation, 0), options.legacyReservationMax)
  );
  const [electionDelayTurns, setElectionDelayTurns] = useState(
    options.electionDelays.includes(convention.electionDelayTurns)
      ? convention.electionDelayTurns
      : (options.electionDelays[0] ?? convention.electionDelayTurns)
  );
  // Submitting is final, so the first press only asks for confirmation.
  const [confirming, setConfirming] = useState(false);

  if (options.targets.length === 0) {
    return <p>This country has no system of government a convention can adopt.</p>;
  }

  const electionTurn = convention.draftDeadlineTurn + electionDelayTurns;
  const primaryButton =
    "rounded border border-primary/40 bg-primary/10 px-3 py-1 text-body text-primary hover:bg-primary/20 disabled:opacity-40 disabled:cursor-not-allowed";

  return (
    <form
      className="space-y-3 rounded border border-card-border p-3"
      data-testid="regime-convention-draft-form"
      onSubmit={(e) => {
        e.preventDefault();
        setConfirming(true);
      }}
    >
      <p className="text-foreground/90">
        Submit a draft before turn {convention.draftDeadlineTurn} or the convention dissolves.
      </p>
      <label className="block space-y-1">
        <span className="font-medium text-foreground/90">New system of government</span>
        <select
          value={targetSystem}
          onChange={(e) => {
            setTargetSystem(e.target.value);
            setConfirming(false);
          }}
          disabled={busy}
          className="block w-full rounded border border-card-border bg-background px-2 py-1.5 text-body text-foreground"
          data-testid="regime-convention-target"
        >
          {options.targets.map((t) => {
            const label = governmentSystemLabel(t);
            return (
              <option key={t} value={t}>
                {label.charAt(0).toUpperCase() + label.slice(1)}
              </option>
            );
          })}
        </select>
      </label>
      <label className="block space-y-1">
        <span className="font-medium text-foreground/90">
          Reserved for the ruling party: {legacyReservation}% of the new legislature
        </span>
        <input
          type="range"
          min={0}
          max={options.legacyReservationMax}
          step={1}
          value={legacyReservation}
          onChange={(e) => {
            setLegacyReservation(Number(e.target.value));
            setConfirming(false);
          }}
          disabled={busy}
          className="block w-full accent-primary"
          data-testid="regime-convention-reservation"
        />
      </label>
      <fieldset className="space-y-1">
        <legend className="font-medium text-foreground/90">
          First election after the deadline
        </legend>
        <div className="flex flex-wrap gap-2">
          {options.electionDelays.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={electionDelayTurns === d}
              disabled={busy}
              onClick={() => {
                setElectionDelayTurns(d);
                setConfirming(false);
              }}
              className={`px-3 py-1 text-body disabled:opacity-40 ${pillClass(electionDelayTurns === d)}`}
              data-testid={`regime-convention-delay-${d}`}
            >
              {d} turns
            </button>
          ))}
        </div>
      </fieldset>
      <p>
        Ratification starts on turn {convention.draftDeadlineTurn}. The country converts and calls
        its snap election on turn {electionTurn}.
      </p>
      {confirming ? (
        <div className="space-y-2" data-testid="regime-convention-draft-confirm">
          <p className="text-foreground/90">These terms cannot be changed once submitted.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onSubmit({ targetSystem, legacyReservation, electionDelayTurns })}
              className={primaryButton}
              data-testid="regime-convention-draft-submit"
            >
              {busy ? "Submitting" : "Submit draft"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
              className="rounded border border-card-border px-3 py-1 text-body text-foreground disabled:opacity-40"
            >
              Keep editing
            </button>
          </div>
        </div>
      ) : (
        <button
          type="submit"
          disabled={busy}
          className={primaryButton}
          data-testid="regime-convention-draft-review"
        >
          Review draft
        </button>
      )}
    </form>
  );
}

function ScalarCard({
  label,
  value,
  band,
  history,
  projection,
  currentTurn: _currentTurn,
  tone,
  testId,
}: ScalarCardProps) {
  const HIST_TURNS = 24;
  const recent = [...history].sort((a, b) => a.turn - b.turn).slice(-HIST_TURNS);

  // Series we plot: each recent history entry's `next` value, then the
  // projection values. Connect history -> projection so the line is
  // continuous across the "now" tick.
  const histPts = recent.map((h) => h.next);
  const projPts = projection ?? [];

  const stroke = tone === "success" ? "var(--success)" : "var(--info)";
  const sparkW = 200;
  const sparkH = 48;
  const total = histPts.length + projPts.length;
  const hasSeries = total > 1;
  const xStep = hasSeries ? sparkW / (total - 1) : 0;
  const yFor = (v: number): number => sparkH - (v / 100) * sparkH;

  const histPath = histPts
    .map((v, i) => `${i === 0 ? "M" : "L"}${roundCoord(i * xStep)},${roundCoord(yFor(v))}`)
    .join(" ");

  // Projection path starts at the last history point so the line is
  // continuous across the boundary.
  const projStartIdx = histPts.length - 1;
  const projPath = projPts.length
    ? `M${roundCoord(projStartIdx * xStep)},${roundCoord(
        yFor(histPts[histPts.length - 1] ?? value)
      )} ` +
      projPts
        .map((v, i) => `L${roundCoord((projStartIdx + 1 + i) * xStep)},${roundCoord(yFor(v))}`)
        .join(" ")
    : "";

  const projTip = projPts.length ? projPts[projPts.length - 1] : null;
  const delta = projTip !== null ? projTip - value : null;
  const deltaLabel =
    delta === null
      ? null
      : delta > 0.1
        ? `↑ projected +${formatScore(delta, 1)} over 48 turns`
        : delta < -0.1
          ? `↓ projected ${formatScore(delta, 1)} over 48 turns`
          : "≈ projected flat over 48 turns";

  const readableBand = band ? band.charAt(0).toUpperCase() + band.slice(1) : "Unknown";

  return (
    <div
      data-testid={testId}
      className="rounded-lg border border-card-border bg-background/50 p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <dt className="text-body-sm text-muted">{label}</dt>
        <dd className="rounded-md border border-card-border bg-card px-2 py-0.5 text-body-sm text-muted">
          {readableBand}
        </dd>
      </div>
      <dd className="mt-1 text-heading font-bold tabular-nums text-foreground">
        {formatScore(value, 1)}
      </dd>
      {hasSeries && (
        <svg
          viewBox={`0 0 ${sparkW} ${sparkH}`}
          className="mt-2 h-12 w-full"
          aria-label={`${label} history and projection`}
          data-testid={`${testId}-spark`}
        >
          {/* Background bands for quick visual reference */}
          <rect
            x="0"
            y={yFor(60)}
            width={sparkW}
            height={sparkH - yFor(60)}
            fill="currentColor"
            opacity="0.04"
          />
          {/* History (solid) */}
          {histPath && <path d={histPath} stroke={stroke} strokeWidth="1.5" fill="none" />}
          {/* Projection (dashed) */}
          {projPath && (
            <path
              d={projPath}
              stroke={stroke}
              strokeWidth="1.5"
              fill="none"
              strokeDasharray="3 2"
              opacity="0.7"
            />
          )}
          {/* "Now" tick */}
          {projPts.length > 0 && (
            <line
              x1={roundCoord(projStartIdx * xStep)}
              y1="0"
              x2={roundCoord(projStartIdx * xStep)}
              y2={sparkH}
              stroke="currentColor"
              strokeWidth="0.5"
              opacity="0.3"
              strokeDasharray="2 2"
            />
          )}
        </svg>
      )}
      <dd className="mt-3">
        <RegimeChangeHistory entries={history} />
      </dd>
      {deltaLabel && (
        <dd className="mt-1.5 text-body-sm text-muted" data-testid={`${testId}-projection-label`}>
          {deltaLabel}
        </dd>
      )}
    </div>
  );
}
