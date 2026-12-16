"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowUpRight, Check, Search } from "lucide-react";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { SmallButton } from "../dense/DenseKit";
import { FiguresGrid } from "../ledger/FiguresGrid";
import { formatCount, formatScore } from "@/lib/ui/numbers";
import type { CeoCompensationTier } from "@/lib/db/types/corporation";
import type { MandateKpiKind } from "@/lib/corporations/groups/managementTypes";
import { kpiTargetBounds } from "@/lib/corporations/rules/subsidiaryGovernance";
import type { GroupManagementView, useGroupManagement } from "./useGroupManagement";
import { formatCeoStyle } from "./mandatePresets";

type Member = GroupManagementView["members"][number];

interface NppCandidate {
  id: string;
  sequentialId?: number | null;
  name: string;
  style: string;
  personality?: { loyalty: number; ambition: number; stubbornness: number };
  level: number;
  laneTurns: number;
  laneRelMarginPp?: number | null;
  kpisMet?: number;
  kpisMissed?: number;
  scouting?: {
    scouted: boolean;
    tier: "unproven" | "promising" | "solid" | "standout" | "elite" | "luminary";
    turnsLogged: number;
    turnsRemainingToReveal: number;
  };
  hireTerms?: {
    eligible: boolean;
    riskPremiumMult: number;
    tier: "preferred" | "standard" | "cautious" | "premium" | "blocked";
  };
}

export interface KpiDraftState {
  enabled: boolean;
  kind: MandateKpiKind;
  targetValue: string;
  durationTurns: 24 | 48;
  bonusSharePct: string;
  dirty: boolean;
}

const KPI_KINDS: readonly MandateKpiKind[] = ["margin", "growth", "dividends", "stability"];
const COMP_TIERS: readonly CeoCompensationTier[] = ["austerity", "market", "incentive"];

const KPI_DEFAULT_TARGET: Record<MandateKpiKind, { target: string; duration: 24 | 48 }> = {
  margin: { target: "15", duration: 24 },
  growth: { target: "2", duration: 48 },
  dividends: { target: "25", duration: 24 },
  stability: { target: "25", duration: 24 },
};

export function DarkCheckbox({
  checked,
  onChange,
  disabled,
  ariaLabel,
  insideLabel = false,
  className = "",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  insideLabel?: boolean;
  className?: string;
}) {
  const inner = (
    <>
      <input
        type="checkbox"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className={`flex h-4 w-4 items-center justify-center rounded-[3px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-primary/50 peer-disabled:opacity-40 ${
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-card-border bg-card-elevated hover:border-foreground/40"
        }`}
      >
        {checked && <Check size={11} strokeWidth={2.75} />}
      </span>
    </>
  );

  if (insideLabel) {
    return (
      <span
        className={`relative inline-flex h-4 w-4 shrink-0 items-center justify-center ${className}`}
      >
        {inner}
      </span>
    );
  }

  return (
    <label
      className={`relative inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center ${
        disabled ? "cursor-not-allowed opacity-50" : ""
      } ${className}`}
    >
      {inner}
    </label>
  );
}

export function ToggleCard({
  label,
  help,
  checked,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      className={`flex cursor-pointer items-start justify-between gap-3 rounded-[calc(var(--corp-rad,6px)-1px)] border p-3 transition-colors ${
        checked
          ? "border-primary/60 bg-primary/10"
          : "border-card-border bg-background hover:border-foreground/30"
      }`}
    >
      <span className="min-w-0 space-y-0.5">
        <span className="block text-body-sm font-semibold text-foreground">{label}</span>
        <span className="block text-body-sm leading-snug text-muted">{help}</span>
      </span>
      <DarkCheckbox checked={checked} onChange={onChange} insideLabel className="mt-0.5" />
    </label>
  );
}

export function MandateKpiSection({
  draft,
  compensationTier,
  onChange,
}: {
  draft: KpiDraftState;
  compensationTier: CeoCompensationTier;
  onChange: (next: KpiDraftState) => void;
}) {
  const t = useTranslations("corporations.group");

  return (
    <div className="space-y-2.5 border-t border-card-border pt-4">
      <span className="block text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
        {t("mandate.kpiSectionTitle")}
      </span>
      <ToggleCard
        label={t("mandate.kpiAttachLabel")}
        help={t("mandate.kpiAttachHelp")}
        checked={draft.enabled}
        onChange={(enabled) => onChange({ ...draft, enabled, dirty: true })}
      />
      {draft.enabled && (
        <div className="space-y-3 rounded-[calc(var(--corp-rad,6px)-1px)] border border-card-border bg-background p-3">
          <div className="space-y-1.5">
            <span className="block text-body-sm text-muted">{t("mandate.kpiMetricLabel")}</span>
            <div className={`${PILL_TRACK} max-w-full overflow-x-auto`}>
              {KPI_KINDS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={draft.kind === kind}
                  className={`whitespace-nowrap px-2.5 py-1 text-body-sm ${pillClass(draft.kind === kind)}`}
                  onClick={() =>
                    onChange({
                      ...draft,
                      kind,
                      targetValue: KPI_DEFAULT_TARGET[kind].target,
                      durationTurns: KPI_DEFAULT_TARGET[kind].duration,
                      dirty: true,
                    })
                  }
                >
                  {t("mandate.kpiKinds." + kind)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-body-sm text-muted">
              {t("mandate.kpiTargetLabels." + draft.kind)}
              <input
                type="number"
                min={kpiTargetBounds(draft.kind).min}
                max={kpiTargetBounds(draft.kind).max}
                step={1}
                value={draft.targetValue}
                onChange={(e) => onChange({ ...draft, targetValue: e.target.value, dirty: true })}
                className="mt-1 block h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card px-2.5 font-mono text-body-sm tabular-nums text-foreground"
              />
            </label>

            <div className="space-y-1">
              <span className="block text-body-sm text-muted">{t("mandate.kpiWindowLabel")}</span>
              <div className={PILL_TRACK}>
                {([24, 48] as const).map((turns) => (
                  <button
                    key={turns}
                    type="button"
                    aria-pressed={draft.durationTurns === turns}
                    className={`px-2.5 py-1 font-mono text-body-sm ${pillClass(draft.durationTurns === turns)}`}
                    onClick={() => onChange({ ...draft, durationTurns: turns, dirty: true })}
                  >
                    {t("mandate.kpiWindowTurns", { turns })}
                  </button>
                ))}
              </div>
            </div>

            {compensationTier === "incentive" && (
              <label className="block text-body-sm text-muted">
                {t("mandate.kpiBonusLabel")}
                <input
                  type="number"
                  min={0}
                  max={5}
                  step={0.5}
                  value={draft.bonusSharePct}
                  onChange={(e) =>
                    onChange({ ...draft, bonusSharePct: e.target.value, dirty: true })
                  }
                  className="mt-1 block h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card px-2.5 font-mono text-body-sm tabular-nums text-foreground"
                />
              </label>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function CompensationTierPicker({
  value,
  onChange,
}: {
  value: CeoCompensationTier;
  onChange: (tier: CeoCompensationTier) => void;
}) {
  const t = useTranslations("corporations.group");
  return (
    <div className="space-y-2">
      <span className="block text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
        {t("mandate.compTierTitle")}
      </span>
      <div
        role="radiogroup"
        aria-label={t("mandate.compTierTitle")}
        className="grid gap-2 sm:grid-cols-3"
      >
        {COMP_TIERS.map((tier) => {
          const active = value === tier;
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(tier)}
              className={`rounded-[calc(var(--corp-rad,6px)-1px)] border p-2.5 text-left transition-colors ${
                active
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-card-border bg-background text-muted hover:border-foreground/30 hover:text-foreground"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-body-sm font-semibold text-foreground">
                  {t("mandate.compTiers." + tier)}
                </span>
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    active ? "bg-primary" : "border border-card-border"
                  }`}
                  aria-hidden="true"
                />
              </div>
              <p className="mt-1 text-body-sm leading-snug text-muted">
                {t("mandate.compTierHelps." + tier)}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ExecutivePickerPanel({
  member,
  busy,
  onAppointed,
}: {
  member: Member;
  busy: boolean;
  onAppointed: () => Promise<void>;
}) {
  const t = useTranslations("corporations.group");
  const [candidates, setCandidates] = useState<NppCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [preserveDirection, setPreserveDirection] = useState(true);
  const [appointingId, setAppointingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<"level" | "name">("level");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/corporations/${member.id}/subsidiary/appoint-ceo`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || t("directionUI.failed"));
        setCandidates(body.candidates ?? []);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setErr(e instanceof Error ? e.message : t("directionUI.failed"));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [member.id, t]);

  const visibleCandidates = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const list = q
      ? candidates.filter(
          (c) => c.name.toLocaleLowerCase().includes(q) || c.style.toLocaleLowerCase().includes(q)
        )
      : [...candidates];
    list.sort((a, b) =>
      sortBy === "level"
        ? b.level - a.level || b.laneTurns - a.laneTurns || a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name)
    );
    return list;
  }, [candidates, query, sortBy]);

  async function appoint(candidateId: string) {
    setAppointingId(candidateId);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${member.id}/subsidiary/appoint-ceo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The appoint route takes the seat type plus the chosen executive; it has no
        // candidateId field, so a bare id fails body validation before any write.
        body: JSON.stringify({ ceoType: "npp", forcedNppId: candidateId, preserveDirection }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || t("directionUI.failed"));
      await onAppointed();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("directionUI.failed"));
    } finally {
      setAppointingId(null);
    }
  }

  const alignTone =
    member.ceoAlignmentBand === "aligned"
      ? "text-success"
      : member.ceoAlignmentBand === "friction"
        ? "text-warning"
        : "text-muted";
  const profileHref = member.ceoSequentialId
    ? `/politicians/npp/${member.ceoSequentialId}`
    : member.ceoId
      ? `/politicians/npp/${member.ceoId}`
      : null;
  const stats = member.ceoStats;
  const personality = member.ceoPersonality;
  const trackRows = member.ceoTrackRecord ?? [];
  const otherLanes = trackRows.filter((row) => row.lane !== member.ceoLane);

  const overheadSummary = stats
    ? stats.frictionOverheadPp > 0 && stats.overheadDiscountPp === 0
      ? t("mandate.statOverheadFriction", { pp: stats.frictionOverheadPp })
      : stats.overheadDiscountPp > 0
        ? t("mandate.statOverheadDiscount", { pp: stats.overheadDiscountPp })
        : t("mandate.statOverheadCap", { pct: stats.maxOverheadDiscountPct })
    : null;
  const cadenceSummary = stats
    ? stats.strategyCadenceDelta < 0
      ? t("mandate.statCadenceFaster", { turns: Math.abs(stats.strategyCadenceDelta) })
      : stats.strategyCadenceDelta > 0
        ? t("mandate.statCadenceSlower", { turns: stats.strategyCadenceDelta })
        : t("mandate.statCadenceStandard")
    : null;

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-[calc(var(--corp-rad,6px)-1px)] border border-card-border bg-background p-3.5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body-sm uppercase tracking-[0.08em] text-muted">
              {t("mandate.currentExecutiveLabel")}
            </span>
            <div className="flex items-center gap-3">
              {member.governanceGrade && (
                <span className="font-mono text-body-sm text-muted">
                  {t("mandate.govGradeShort", { grade: member.governanceGrade })}
                </span>
              )}
              {profileHref && (
                <Link
                  href={profileHref}
                  className="inline-flex items-center gap-1 text-body-sm font-medium text-primary hover:underline"
                >
                  <span>{t("mandate.viewProfile")}</span>
                  <ArrowUpRight size={13} aria-hidden="true" />
                </Link>
              )}
            </div>
          </div>
          <p className="flex flex-wrap items-baseline gap-2 text-body font-semibold text-foreground">
            <span>{member.ceoName ?? t("mandate.vacantCeo")}</span>
            {member.ceoLevel != null && (
              <span className="font-mono text-body-sm text-gold">
                {t("mandate.levelBadge", { level: member.ceoLevel })}
              </span>
            )}
            {member.ceoAlignment != null && (
              <span className={`font-mono text-body-sm font-normal ${alignTone}`}>
                · {t("mandate.alignmentLabel", { score: member.ceoAlignment })}
              </span>
            )}
          </p>
          <p className="text-body-sm text-muted">
            {member.ceoStyle ? <span>{formatCeoStyle(member.ceoStyle)}</span> : null}
            {member.ceoSalary != null && (
              <span className="font-mono tabular-nums">
                {member.ceoStyle ? " · " : ""}
                {t("mandate.salaryDailyShort", { amount: formatCount(member.ceoSalary) })}
              </span>
            )}
            {((member.ceoKpisMet ?? 0) > 0 || (member.ceoKpisMissed ?? 0) > 0) && (
              <span>
                {" · "}
                {t("mandate.kpiRecordSummary", {
                  met: member.ceoKpisMet ?? 0,
                  missed: member.ceoKpisMissed ?? 0,
                })}
              </span>
            )}
          </p>
          {(member.mandateFit || (member.ceoFrictionOverheadPp ?? 0) > 0) && (
            <p className="text-body-sm text-muted">
              {member.mandateFit && (
                <span
                  className={
                    member.mandateFit === "aligned"
                      ? "text-success"
                      : member.mandateFit === "clash"
                        ? "text-warning"
                        : "text-muted"
                  }
                >
                  {t("mandate.mandateFit." + member.mandateFit)}
                </span>
              )}
              {(member.ceoFrictionOverheadPp ?? 0) > 0 && (
                <span className="text-warning">
                  {member.mandateFit ? " · " : ""}
                  {t("mandate.alignmentFrictionNote", { pp: member.ceoFrictionOverheadPp })}
                </span>
              )}
            </p>
          )}
        </div>

        {stats && (
          <div className="space-y-2 border-t border-card-border/70 pt-3">
            <span className="block text-body-sm uppercase tracking-[0.08em] text-muted">
              {t("mandate.statsTitle")}
            </span>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
              <div>
                <dt className="text-body-sm text-muted">{t("mandate.statOverhead")}</dt>
                <dd
                  className={`font-mono text-body-sm tabular-nums ${
                    stats.frictionOverheadPp > 0 && stats.overheadDiscountPp === 0
                      ? "text-warning"
                      : stats.overheadDiscountPp > 0
                        ? "text-success"
                        : "text-foreground"
                  }`}
                >
                  {overheadSummary}
                </dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted">{t("mandate.statPricing")}</dt>
                <dd className="font-mono text-body-sm tabular-nums text-foreground">
                  {stats.pricingSpeedPct}%
                </dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted">{t("mandate.statLogistics")}</dt>
                <dd className="font-mono text-body-sm tabular-nums text-foreground">
                  {stats.logisticsHeadroom > 0
                    ? t("mandate.statLogisticsBonus", { slots: stats.logisticsHeadroom })
                    : t("mandate.statLogisticsBase")}
                </dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted">{t("mandate.statCadence")}</dt>
                <dd
                  className={`font-mono text-body-sm tabular-nums ${
                    stats.strategyCadenceDelta < 0
                      ? "text-success"
                      : stats.strategyCadenceDelta > 0
                        ? "text-warning"
                        : "text-foreground"
                  }`}
                >
                  {cadenceSummary}
                </dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted">{t("mandate.statGrowth")}</dt>
                <dd className="font-mono text-body-sm tabular-nums text-foreground">
                  {formatScore(stats.trackRecordSpeedMult, 2)}x
                </dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted">{t("mandate.statProfitCap")}</dt>
                <dd className="font-mono text-body-sm tabular-nums text-foreground">
                  {stats.payDemandMultPct !== 0
                    ? t("mandate.statProfitCapMod", {
                        cap: stats.profitShareCapPct,
                        mod: `${stats.payDemandMultPct > 0 ? "+" : ""}${stats.payDemandMultPct}`,
                      })
                    : `${stats.profitShareCapPct}%`}
                </dd>
              </div>
            </dl>
          </div>
        )}

        {(personality || (member.ceoLaneTurns ?? 0) > 0 || stats?.nextGate !== undefined) && (
          <div className="space-y-2.5 border-t border-card-border/70 pt-3">
            {personality && (
              <div className="grid grid-cols-3 gap-3">
                {(
                  [
                    ["traitLoyalty", personality.loyalty, "bg-info"],
                    ["traitAmbition", personality.ambition, "bg-primary"],
                    ["traitStubbornness", personality.stubbornness, "bg-warning"],
                  ] as const
                ).map(([labelKey, score, barClass]) => (
                  <div key={labelKey} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-1 text-body-sm">
                      <span className="text-muted">{t("mandate." + labelKey)}</span>
                      <span className="font-mono tabular-nums text-foreground">{score}</span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-card-elevated">
                      <div
                        className={`h-full rounded-full ${barClass}`}
                        style={{ width: `${Math.min(100, Math.max(0, score))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1 text-body-sm text-muted">
              {(member.ceoLaneTurns ?? 0) > 0 && (
                <p>
                  <span className="text-foreground">{t("mandate.statTrackRecord")}:</span>{" "}
                  <span className="font-mono tabular-nums">
                    {t("mandate.candidateRecord", {
                      samples: formatCount(member.ceoLaneTurns ?? 0),
                    })}
                  </span>
                  {member.ceoLaneRelMarginPp != null && (
                    <span className="font-mono tabular-nums">
                      {" · "}
                      {t("mandate.peerMarginStat", {
                        margin: `${member.ceoLaneRelMarginPp >= 0 ? "+" : ""}${member.ceoLaneRelMarginPp}`,
                      })}
                    </span>
                  )}
                </p>
              )}

              {stats && (
                <p>
                  {stats.nextGate ? (
                    <>
                      <span className="text-foreground">
                        {t("mandate.statNextTier", { level: stats.nextGate.nextLevel })}:
                      </span>{" "}
                      {stats.nextGate.minTurns != null && stats.nextGate.minRelMarginPp != null
                        ? stats.nextGate.minKpisMet != null
                          ? t("mandate.statNextTierMeritKpi", {
                              turns: stats.nextGate.minTurns,
                              margin: stats.nextGate.minRelMarginPp,
                              kpis: stats.nextGate.minKpisMet,
                            })
                          : t("mandate.statNextTierMerit", {
                              turns: stats.nextGate.minTurns,
                              margin: stats.nextGate.minRelMarginPp,
                            })
                        : t("mandate.statNextTierFormula")}
                    </>
                  ) : (
                    <span className="text-gold">{t("mandate.statMaxTier")}</span>
                  )}
                </p>
              )}

              {otherLanes.length > 0 && (
                <p>
                  <span className="text-foreground">{t("mandate.statOtherLanes")}:</span>{" "}
                  {otherLanes
                    .slice(0, 3)
                    .map((row) => `${row.lane} L${row.level} (${row.turns}t)`)
                    .join(" · ")}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      <ToggleCard
        label={t("mandate.preserveDirection")}
        help={t("mandate.executiveHelp")}
        checked={preserveDirection}
        onChange={setPreserveDirection}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-48 flex-1">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            type="search"
            aria-label={t("mandate.searchExecutives")}
            placeholder={t("mandate.searchExecutives")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background pl-8 pr-3 text-body-sm text-foreground placeholder:text-muted"
          />
        </div>
        <div className={PILL_TRACK}>
          <button
            type="button"
            className={`px-2.5 py-1 text-body-sm ${pillClass(sortBy === "level")}`}
            onClick={() => setSortBy("level")}
          >
            {t("mandate.sortByLevel")}
          </button>
          <button
            type="button"
            className={`px-2.5 py-1 text-body-sm ${pillClass(sortBy === "name")}`}
            onClick={() => setSortBy("name")}
          >
            {t("mandate.sortByName")}
          </button>
        </div>
      </div>

      {err && (
        <p role="alert" className="text-body-sm text-error">
          {err}
        </p>
      )}

      {loading ? (
        <p className="text-body-sm text-muted">{t("mandate.loadingCandidates")}</p>
      ) : visibleCandidates.length === 0 ? (
        <p className="text-body-sm text-muted">{t("mandate.noCandidates")}</p>
      ) : (
        <div className="divide-y divide-card-border rounded-[calc(var(--corp-rad,6px)-1px)] border border-card-border bg-background">
          {visibleCandidates.slice(0, 20).map((c) => {
            const scouted = c.scouting?.scouted === true;
            const blockedByGov = c.hireTerms?.eligible === false;
            const riskPremiumPct =
              c.hireTerms && c.hireTerms.riskPremiumMult > 1
                ? Math.round((c.hireTerms.riskPremiumMult - 1) * 100)
                : 0;
            return (
              <div key={c.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="truncate text-body-sm font-semibold text-foreground">
                      {c.name}
                    </span>
                    <span className="font-mono text-body-sm text-gold">
                      {t("mandate.levelBadge", { level: c.level })}
                    </span>
                    {c.scouting && (
                      <span className="text-body-sm text-muted">
                        · {t("mandate.scoutingTiers." + c.scouting.tier)}
                      </span>
                    )}
                    <Link
                      href={`/politicians/npp/${c.sequentialId ?? c.id}`}
                      className="text-body-sm text-primary hover:underline"
                    >
                      {t("mandate.candidateProfile")}
                    </Link>
                  </div>
                  <p className="mt-0.5 text-body-sm text-muted">
                    <span>{formatCeoStyle(c.style)}</span>
                    {scouted ? (
                      <>
                        {" · "}
                        {t("mandate.candidateRecord", { samples: formatCount(c.laneTurns) })}
                        {c.laneRelMarginPp != null && (
                          <span className="font-mono tabular-nums">
                            {" · "}
                            {t("mandate.peerMarginStat", {
                              margin: `${c.laneRelMarginPp >= 0 ? "+" : ""}${c.laneRelMarginPp}`,
                            })}
                          </span>
                        )}
                        {((c.kpisMet ?? 0) > 0 || (c.kpisMissed ?? 0) > 0) && (
                          <span>
                            {" · "}
                            {t("mandate.kpiRecordSummary", {
                              met: c.kpisMet ?? 0,
                              missed: c.kpisMissed ?? 0,
                            })}
                          </span>
                        )}
                      </>
                    ) : c.scouting ? (
                      <>
                        {" · "}
                        {t("mandate.unscoutedHint", { turns: c.scouting.turnsRemainingToReveal })}
                      </>
                    ) : (
                      <>
                        {" · "}
                        {t("mandate.candidateRecord", { samples: formatCount(c.laneTurns) })}
                      </>
                    )}
                    {riskPremiumPct > 0 && !blockedByGov && (
                      <span className="text-warning">
                        {" · "}
                        {t("mandate.govRiskPremium", { pct: riskPremiumPct })}
                      </span>
                    )}
                  </p>
                </div>
                <SmallButton
                  type="button"
                  tone={blockedByGov ? "default" : "primary"}
                  disabled={busy || appointingId !== null || blockedByGov}
                  onClick={() => void appoint(c.id)}
                >
                  {blockedByGov
                    ? t("mandate.govBlockedL8")
                    : appointingId === c.id
                      ? t("mandate.hiring")
                      : t("mandate.hireButton")}
                </SmallButton>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PayReviewPanel({
  member,
  busy,
  save,
  onDone,
}: {
  member: Member;
  busy: boolean;
  save: ReturnType<typeof useGroupManagement>["save"];
  onDone: () => void;
}) {
  const t = useTranslations("corporations.group");
  const demand = member.ceoPay!.demand!;
  const currentSalary = member.ceoSalary ?? 0;
  const raisePct =
    currentSalary > 0 ? Math.round(((demand.amount - currentSalary) / currentSalary) * 100) : null;
  const [counterText, setCounterText] = useState(String(Math.round(demand.amount * 0.9)));
  const [err, setErr] = useState("");

  async function respond(decision: "accept" | "counter" | "replace") {
    setErr("");
    const parsed = Number(counterText);
    if (decision === "counter" && (!Number.isFinite(parsed) || parsed < 0)) {
      setErr(t("directionUI.failed"));
      return;
    }
    const ok = await save({
      action: "ceoPayRespond",
      memberId: member.id,
      decision,
      ...(decision === "counter" ? { counterSalary: Math.round(parsed) } : {}),
    });
    if (ok) onDone();
    else setErr(t("directionUI.failed"));
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h4 className="text-body font-semibold text-foreground">{t("mandate.payReviewTitle")}</h4>
        <p className="text-body-sm text-muted">
          {t("mandate.payReviewSummary", {
            demand: formatCount(demand.amount),
            current: formatCount(currentSalary),
            expires: demand.expiresTurn,
          })}
        </p>
        {(member.payDemandFrozen || member.forCauseWindowActive) && (
          <p className="text-body-sm text-warning">
            {member.payDemandFrozen ? t("mandate.payFrozenNote") : ""}
            {member.payDemandFrozen && member.forCauseWindowActive ? " · " : ""}
            {member.forCauseWindowActive ? t("mandate.forCauseNote") : ""}
          </p>
        )}
      </div>

      <FiguresGrid
        columns={{ base: 2, md: 3 }}
        cells={[
          {
            key: "current",
            label: t("mandate.payCurrentLabel"),
            value: formatCount(currentSalary),
            sub: t("mandate.perDay"),
          },
          {
            key: "requested",
            label: t("mandate.payRequestedLabel"),
            value: <span className="text-warning">{formatCount(demand.amount)}</span>,
            sub: raisePct != null ? `${raisePct >= 0 ? "+" : ""}${raisePct}%` : t("mandate.perDay"),
          },
          {
            key: "expires",
            label: t("mandate.payExpiresLabel"),
            value: `T${demand.expiresTurn}`,
            sub:
              member.ceoAlignment != null
                ? t("mandate.alignmentLabel", { score: member.ceoAlignment })
                : (member.ceoName ?? ""),
          },
        ]}
      />

      {err && (
        <p role="alert" className="text-body-sm text-error">
          {err}
        </p>
      )}

      <div className="space-y-3 rounded-[calc(var(--corp-rad,6px)-1px)] border border-card-border bg-background p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <SmallButton
            type="button"
            tone="primary"
            disabled={busy}
            onClick={() => void respond("accept")}
          >
            {t("mandate.payAccept")}
          </SmallButton>
          <SmallButton type="button" disabled={busy} onClick={() => void respond("replace")}>
            {t("mandate.payReplace")}
          </SmallButton>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-card-border pt-3">
          <input
            type="number"
            min={0}
            step={100}
            aria-label={t("mandate.payCounterPlaceholder")}
            placeholder={t("mandate.payCounterPlaceholder")}
            value={counterText}
            onChange={(e) => setCounterText(e.target.value)}
            className="h-7 w-40 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card px-2 font-mono text-body-sm tabular-nums text-foreground"
          />
          <SmallButton type="button" disabled={busy} onClick={() => void respond("counter")}>
            {t("mandate.payCounter")}
          </SmallButton>
        </div>
        <p className="text-body-sm text-muted">{t("mandate.payAlignmentHint")}</p>
      </div>
    </div>
  );
}
