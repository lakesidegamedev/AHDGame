"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { CorporationLogo } from "../CorporationLogo";
import { SmallButton } from "../dense/DenseKit";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import type {
  CeoCompensationTier,
  CorpOperatorAction,
  CorpOperatorPermission,
} from "@/lib/db/types/corporation";
import type { GroupObjective } from "@/lib/corporations/groups/managementTypes";
import { clampKpiTargetValue } from "@/lib/corporations/rules/subsidiaryGovernance";
import type { GroupManagementView, useGroupManagement } from "./useGroupManagement";
import {
  CompensationTierPicker,
  ExecutivePickerPanel,
  MandateKpiSection,
  PayReviewPanel,
  ToggleCard,
  type KpiDraftState,
} from "./GroupMandateDrawerPanels";
import {
  formatCeoStyle,
  GATE_BUNDLES,
  MANDATE_PRESETS,
  MANDATE_PRESET_KEYS,
  OBJECTIVES,
  PERMISSION_GROUPS,
  type MandatePresetKey,
} from "./mandatePresets";

type Member = GroupManagementView["members"][number];
export type MandateDrawerTab = "mandate" | "permissions" | "executive" | "pay";

const PERMISSIONS: readonly CorpOperatorPermission[] = ["allow", "ask", "never"];

function gatePillClass(active: boolean, perm: CorpOperatorPermission): string {
  if (!active) {
    return "rounded-full px-2.5 py-0.5 text-body-sm text-muted transition-colors hover:bg-card-elevated hover:text-foreground";
  }
  if (perm === "allow") {
    return "rounded-full bg-primary px-2.5 py-0.5 text-body-sm font-semibold text-primary-foreground transition-colors";
  }
  if (perm === "ask") {
    return "rounded-full bg-warning/20 px-2.5 py-0.5 text-body-sm font-semibold text-warning ring-1 ring-inset ring-warning/40 transition-colors";
  }
  return "rounded-full bg-error/20 px-2.5 py-0.5 text-body-sm font-semibold text-error ring-1 ring-inset ring-error/40 transition-colors";
}

export function GroupMandateDrawer({
  member: m,
  data,
  busy,
  save,
  initialTab = "mandate",
  onRefresh,
  memberPosition,
  close,
}: {
  member: Member;
  data: GroupManagementView;
  busy: boolean;
  save: ReturnType<typeof useGroupManagement>["save"];
  initialTab?: MandateDrawerTab;
  onRefresh?: () => Promise<void> | void;
  memberPosition?: {
    index: number;
    total: number;
    onPrev: () => void;
    onNext: () => void;
  };
  close: () => void;
}) {
  const t = useTranslations("corporations.group");
  const titleId = useId();
  const npp = m.operator === "npp";
  const hasOpenDemand = Boolean(npp && m.ceoPay?.demand);

  const [tab, setTab] = useState<MandateDrawerTab>(npp ? initialTab : "mandate");
  const [objective, setObjective] = useState<GroupObjective>(m.direction?.objective ?? "balanced");
  const [regions, setRegions] = useState<string[]>(m.direction?.regions ?? []);
  const [investment, setInvestment] = useState(m.direction?.allowInvestment ?? false);
  const [primaryIndustryOnly, setPrimaryIndustryOnly] = useState(
    m.direction?.primaryIndustryOnly ?? false
  );
  const [actions, setActions] = useState<
    Partial<Record<CorpOperatorAction, CorpOperatorPermission>>
  >(() => ({ ...(m.operatorPolicy?.actions ?? {}) }));
  const [sectorTypes, setSectorTypes] = useState<string[]>(
    () => m.operatorPolicy?.sectorTypes ?? []
  );
  const [countryIds, setCountryIds] = useState<string[]>(() => m.operatorPolicy?.countryIds ?? []);
  const [payPolicy, setPayPolicy] = useState<{
    dividendFloor: string;
    autoAcceptPct: string;
    compensationTier: CeoCompensationTier;
  }>(() => ({
    dividendFloor: String(m.parentDividendFloorPct ?? 0),
    autoAcceptPct:
      m.operatorPolicy?.ceoPayAutoAcceptShare != null
        ? String(Math.round(m.operatorPolicy.ceoPayAutoAcceptShare * 100))
        : "",
    compensationTier: m.operatorPolicy?.compensationTier ?? "market",
  }));
  const [kpiDraft, setKpiDraft] = useState<KpiDraftState>(() => {
    const kpi = m.direction?.kpi;
    const clampedTarget = kpi ? clampKpiTargetValue(kpi.kind, kpi.targetValue) : 15;
    return {
      enabled: Boolean(kpi),
      kind: kpi?.kind ?? "margin",
      targetValue: String(clampedTarget),
      durationTurns: kpi && kpi.endTurn - kpi.startTurn >= 48 ? 48 : 24,
      bonusSharePct: String(kpi?.bonusSharePct ?? 3),
      dirty: kpi != null && clampedTarget !== kpi.targetValue,
    };
  });
  const [policyDirty, setPolicyDirty] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [busy, close]);

  const regionById = useMemo(
    () => new Map((data.regions ?? []).map((r) => [r.id, r])),
    [data.regions]
  );

  const availableCountries = useMemo(
    () => [...new Set((data.regions ?? []).map((r) => r.countryId))].sort(),
    [data.regions]
  );

  const filteredRegions = useMemo(() => {
    const q = search.trim().toLocaleLowerCase();
    const list = data.regions ?? [];
    if (!q) return list;
    return list.filter((r) =>
      (r.name + " " + r.countryId + " " + r.id).toLocaleLowerCase().includes(q)
    );
  }, [data.regions, search]);

  function applyDraftPreset(key: MandatePresetKey) {
    const preset = MANDATE_PRESETS[key];
    setError("");
    if (preset.clearDirection) {
      setObjective("balanced");
      setRegions([]);
      setInvestment(true);
      setPrimaryIndustryOnly(false);
    } else if (preset.direction) {
      setObjective(preset.direction.objective);
      setInvestment(preset.direction.allowInvestment);
      setPrimaryIndustryOnly(Boolean(preset.direction.primaryIndustryOnly));
    }
    if (preset.operatorPolicy === null) {
      setActions({});
      setSectorTypes([]);
      setCountryIds([]);
      setPayPolicy((prev) => ({
        ...prev,
        autoAcceptPct: "",
        compensationTier: "market",
      }));
    } else {
      if (preset.operatorPolicy?.actions) {
        setActions({ ...preset.operatorPolicy.actions });
      }
      if (preset.operatorPolicy?.compensationTier) {
        const nextTier = preset.operatorPolicy.compensationTier;
        setPayPolicy((prev) => ({ ...prev, compensationTier: nextTier }));
      }
    }
    setPolicyDirty(true);
    if (preset.dividendFloorPct !== undefined) {
      const nextFloor = String(preset.dividendFloorPct);
      setPayPolicy((prev) => ({ ...prev, dividendFloor: nextFloor }));
    }
  }

  function toggleRegion(regionId: string) {
    setError("");
    setRegions((prev) => {
      if (prev.includes(regionId)) return prev.filter((id) => id !== regionId);
      if (prev.length >= 8) return prev;
      return [...prev, regionId];
    });
  }

  async function handleSaveMandate(e: React.FormEvent) {
    e.preventDefault();
    if (objective === "regional" && !regions.length) {
      setError(t("directionUI.regionRequired"));
      setTab("mandate");
      return;
    }
    setError("");
    const parsedFloor = Number(payPolicy.dividendFloor);
    const floorChanged =
      npp &&
      Number.isFinite(parsedFloor) &&
      Math.round(parsedFloor) !== (m.parentDividendFloorPct ?? 0);

    const kpiPayload =
      npp && kpiDraft.dirty
        ? kpiDraft.enabled
          ? {
              kind: kpiDraft.kind,
              targetValue: clampKpiTargetValue(kpiDraft.kind, Number(kpiDraft.targetValue) || 0),
              durationTurns: kpiDraft.durationTurns,
              ...(payPolicy.compensationTier === "incentive"
                ? {
                    bonusSharePct: Math.max(0, Math.min(5, Number(kpiDraft.bonusSharePct) || 0)),
                  }
                : {}),
            }
          : null
        : undefined;

    let ok: boolean;
    if (npp && (policyDirty || floorChanged)) {
      const autoAcceptNum =
        payPolicy.autoAcceptPct.trim() === "" ? null : Number(payPolicy.autoAcceptPct) / 100;
      ok = await save({
        action: "mandate",
        memberId: m.id,
        direction: {
          objective,
          regions,
          allowInvestment: investment,
          primaryIndustryOnly,
          ...(kpiPayload !== undefined ? { kpi: kpiPayload } : {}),
        },
        ...(policyDirty
          ? {
              operatorPolicy: {
                actions,
                sectorTypes: sectorTypes.length > 0 ? sectorTypes : null,
                countryIds: countryIds.length > 0 ? countryIds : null,
                compensationTier: payPolicy.compensationTier,
                ...(autoAcceptNum === null ||
                (Number.isFinite(autoAcceptNum) && autoAcceptNum >= 0 && autoAcceptNum <= 0.5)
                  ? { ceoPayAutoAcceptShare: autoAcceptNum }
                  : {}),
              },
            }
          : {}),
        ...(floorChanged ? { dividendFloorPct: Math.max(0, Math.min(100, parsedFloor)) } : {}),
      });
    } else {
      ok = await save({
        action: "direction",
        memberId: m.id,
        objective,
        regions,
        allowInvestment: investment,
        ...(npp ? { primaryIndustryOnly } : {}),
        ...(kpiPayload !== undefined ? { kpi: kpiPayload } : {}),
      });
    }
    if (ok) close();
    else setError(t("directionUI.failed"));
  }

  async function handleReturnControl() {
    setError("");
    const ok = await save({
      action: "mandate",
      memberId: m.id,
      clearDirection: true,
      operatorPolicy: null,
      dividendFloorPct: 0,
    });
    if (ok) close();
    else setError(t("directionUI.failed"));
  }

  const showSaveFooter = tab === "mandate" || tab === "permissions";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/65 p-0 pb-[var(--native-dock-height,0px)] backdrop-blur-[2px] sm:items-center sm:p-4 sm:pb-[var(--native-dock-height,0px)]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-xl border border-card-border bg-card shadow-2xl sm:max-h-[88dvh] sm:max-w-2xl sm:rounded-[var(--corp-rad,6px)]"
      >
        {/* Sticky Modal Header */}
        <header className="shrink-0 space-y-2.5 border-b border-card-border px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted">
              {m.tickerSymbol && <span className="font-mono">{m.tickerSymbol}</span>}
              {m.parentControl && (
                <span className="font-mono tabular-nums">
                  {t("directionUI.votingControl", {
                    percent: formatPercent(m.parentControl.votingPercent, 1).replace("%", ""),
                  })}
                </span>
              )}
              {m.governanceGrade && (
                <span
                  className={`font-mono ${
                    m.governanceGrade === "A" || m.governanceGrade === "B"
                      ? "text-success"
                      : m.governanceGrade === "D"
                        ? "text-warning"
                        : m.governanceGrade === "F"
                          ? "text-error"
                          : "text-muted"
                  }`}
                >
                  · {t("mandate.govGradeShort", { grade: m.governanceGrade })}
                </span>
              )}
              {m.isFormalized === false && (
                <span className="text-warning">· {t("mandate.unformalizedBadge")}</span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {memberPosition && (
                <div className="mr-0.5 inline-flex items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background sm:mr-1">
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t("mandate.prevSubsidiary")}
                    onClick={memberPosition.onPrev}
                    className="inline-flex h-7 w-7 items-center justify-center text-muted hover:bg-card-elevated hover:text-foreground disabled:opacity-50"
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                  </button>
                  <span className="px-1.5 font-mono text-body-sm tabular-nums text-muted">
                    {memberPosition.index + 1}/{memberPosition.total}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t("mandate.nextSubsidiary")}
                    onClick={memberPosition.onNext}
                    className="inline-flex h-7 w-7 items-center justify-center text-muted hover:bg-card-elevated hover:text-foreground disabled:opacity-50"
                  >
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              )}
              <SmallButton
                type="button"
                disabled={busy}
                aria-label={t("mandate.closePanel")}
                onClick={close}
              >
                <X size={14} aria-hidden="true" />
                <span className="hidden sm:inline">{t("mandate.closePanel")}</span>
              </SmallButton>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <CorporationLogo logoUrl={m.logoUrl} name={m.name} size="h-8 w-8 sm:h-9 sm:w-9" />
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-heading font-semibold text-foreground">
                {m.name}
              </h2>
              <p className="truncate text-body-sm text-muted">
                {npp ? (
                  <>
                    {m.ceoName ?? t("mandate.vacantCeo")}
                    {m.ceoLevel != null && (
                      <span className="ml-1.5 font-mono text-gold">
                        {t("mandate.levelBadge", { level: m.ceoLevel })}
                      </span>
                    )}
                    {m.ceoStyle && <span className="ml-1.5">· {formatCeoStyle(m.ceoStyle)}</span>}
                    {m.ceoAlignment != null && (
                      <span
                        className={`ml-1.5 font-mono ${
                          m.ceoAlignmentBand === "aligned"
                            ? "text-success"
                            : m.ceoAlignmentBand === "friction"
                              ? "text-warning"
                              : "text-muted"
                        }`}
                      >
                        · {t("mandate.alignmentLabel", { score: m.ceoAlignment })}
                      </span>
                    )}
                  </>
                ) : (
                  t("playerSuggestion")
                )}
              </p>
            </div>
          </div>

          {hasOpenDemand && tab !== "pay" && m.ceoPay?.demand && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[calc(var(--corp-rad,6px)-2px)] border border-warning/40 bg-warning/10 px-3 py-2 text-body-sm">
              <span className="text-foreground">
                <strong className="font-semibold text-warning">
                  {t("mandate.payReviewBadge")}:
                </strong>{" "}
                {t("mandate.payReviewSummary", {
                  demand: formatCount(m.ceoPay.demand.amount),
                  current: formatCount(m.ceoSalary ?? 0),
                  expires: m.ceoPay.demand.expiresTurn,
                })}
              </span>
              <SmallButton type="button" tone="primary" onClick={() => setTab("pay")}>
                {t("mandate.openPayReview")}
              </SmallButton>
            </div>
          )}

          {npp && (
            <div className="max-w-full overflow-x-auto">
              <div className={PILL_TRACK} role="tablist" aria-label={t("mandate.drawerTabs")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "mandate"}
                  className={`whitespace-nowrap px-3 py-1 text-body-sm ${pillClass(tab === "mandate")}`}
                  onClick={() => setTab("mandate")}
                >
                  {t("mandate.tabMandate")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "permissions"}
                  className={`whitespace-nowrap px-3 py-1 text-body-sm ${pillClass(tab === "permissions")}`}
                  onClick={() => setTab("permissions")}
                >
                  {t("mandate.tabPermissions")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "executive"}
                  className={`whitespace-nowrap px-3 py-1 text-body-sm ${pillClass(tab === "executive")}`}
                  onClick={() => setTab("executive")}
                >
                  {t("mandate.openExecutive")}
                </button>
                {hasOpenDemand && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "pay"}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1 text-body-sm ${pillClass(tab === "pay")}`}
                    onClick={() => setTab("pay")}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
                    {t("mandate.openPayReview")}
                  </button>
                )}
              </div>
            </div>
          )}
        </header>

        {/* Scrollable Body */}
        <form
          id="mandate-drawer-form"
          onSubmit={(e) => void handleSaveMandate(e)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-5">
            {error && (
              <p
                role="alert"
                className="rounded border border-error/40 bg-error/10 px-3 py-2 text-body-sm text-error"
              >
                {error}
              </p>
            )}

            {tab === "mandate" && (
              <fieldset className="min-w-0 space-y-5" disabled={busy}>
                {/* Latest AI Turn & KPI Outcome Context */}
                {npp && (m.nppLastDecision || m.ceoPay?.lastGoalOutcome) && (
                  <div className="space-y-1.5">
                    {m.nppLastDecision && (
                      <div className="flex flex-col gap-0.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border/70 bg-background/70 px-3 py-2 text-body-sm sm:flex-row sm:items-baseline sm:gap-2.5">
                        <span className="shrink-0 font-mono text-muted">
                          {t("mandate.lastTurnLabel", { turn: m.nppLastDecision.turn })}
                        </span>
                        <span className="min-w-0 flex-1 text-foreground">
                          {m.nppLastDecision.summary}
                        </span>
                      </div>
                    )}
                    {m.ceoPay?.lastGoalOutcome && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border/70 bg-background/70 px-3 py-2 text-body-sm">
                        <span
                          className={
                            m.ceoPay.lastGoalOutcome.status === "met"
                              ? "text-success"
                              : "text-warning"
                          }
                        >
                          {t(
                            m.ceoPay.lastGoalOutcome.status === "met"
                              ? "mandate.kpiOutcomeMet"
                              : "mandate.kpiOutcomeMissed",
                            {
                              turn: m.ceoPay.lastGoalOutcome.evaluatedTurn,
                              actual: m.ceoPay.lastGoalOutcome.actualValue,
                              target: m.ceoPay.lastGoalOutcome.targetValue,
                            }
                          )}
                        </span>
                        {(m.ceoPay.lastGoalOutcome.bonusPaidLocal ?? 0) > 0 && (
                          <span className="font-mono text-foreground">
                            {t("mandate.kpiBonusPaid", {
                              amount: formatCount(m.ceoPay.lastGoalOutcome.bonusPaidLocal ?? 0),
                            })}
                          </span>
                        )}
                        {m.payDemandFrozen && (
                          <span className="text-warning">{t("mandate.payFrozenNote")}</span>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Quick-Start Presets */}
                {npp && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                        {t("mandate.quickTemplates")}
                      </span>
                      <span className="hidden text-body-sm text-muted sm:inline">
                        {t("mandate.quickTemplatesHint")}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {MANDATE_PRESET_KEYS.map((preset) => (
                        <SmallButton
                          key={preset}
                          type="button"
                          title={t("mandate.presetHints." + preset)}
                          onClick={() => applyDraftPreset(preset)}
                        >
                          {t("mandate.presets." + preset)}
                        </SmallButton>
                      ))}
                    </div>
                  </div>
                )}

                {/* Visual 2x3 Objective Grid */}
                <div className="space-y-2">
                  <span className="block text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                    {t("objective")}
                  </span>
                  <div
                    role="radiogroup"
                    aria-label={t("objective")}
                    className="grid gap-2 sm:grid-cols-2"
                  >
                    {OBJECTIVES.map((obj) => {
                      const active = objective === obj;
                      return (
                        <button
                          key={obj}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => {
                            setObjective(obj);
                            setError("");
                          }}
                          className={`rounded-[calc(var(--corp-rad,6px)-1px)] border p-3 text-left transition-colors ${
                            active
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-card-border bg-background text-muted hover:border-foreground/30 hover:text-foreground"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-body-sm font-semibold text-foreground">
                              {t("objectives." + obj)}
                            </span>
                            <span
                              className={`h-2 w-2 rounded-full ${
                                active ? "bg-primary" : "border border-card-border"
                              }`}
                              aria-hidden="true"
                            />
                          </div>
                          <p className="mt-1 text-body-sm leading-snug text-muted">
                            {t("mandate.shortDescriptions." + obj)}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Capital & Scope Toggle Cards */}
                {npp ? (
                  <div className="space-y-2">
                    <span className="block text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                      {t("mandate.capitalScopeTitle")}
                    </span>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <ToggleCard
                        label={t("investment")}
                        help={t("mandate.investmentShortHelp")}
                        checked={investment}
                        onChange={setInvestment}
                      />
                      <ToggleCard
                        label={t("primaryIndustryOnly")}
                        help={t("mandate.primaryIndustryShortHelp")}
                        checked={primaryIndustryOnly}
                        onChange={setPrimaryIndustryOnly}
                      />
                    </div>
                    {!investment &&
                      ["capacity", "expansion", "regional", "supply"].includes(objective) && (
                        <p className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-body-sm text-warning">
                          {t("directionUI.growthWarning")}
                        </p>
                      )}
                  </div>
                ) : (
                  <p className="rounded border border-card-border bg-background px-3 py-2.5 text-body-sm text-muted">
                    {t("directionUI.playerHelp")}
                  </p>
                )}

                {/* Tag-Chip Region Picker */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                      {t("regions")}
                    </span>
                    <div className="flex items-center gap-2 text-body-sm">
                      <span className="font-mono tabular-nums text-muted">
                        {t("directionUI.selected", { count: regions.length })}
                      </span>
                      {regions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setRegions([])}
                          className="text-info hover:underline"
                        >
                          {t("mandate.clearSelection")}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-body-sm text-muted">{t("directionUI.regionHelp")}</p>

                  {regions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {regions.map((rid) => {
                        const reg = regionById.get(rid);
                        return (
                          <button
                            key={rid}
                            type="button"
                            onClick={() => toggleRegion(rid)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-primary/50 bg-primary/15 px-2.5 py-0.5 text-body-sm font-medium text-foreground hover:bg-primary/25"
                          >
                            <span>{reg ? `${reg.countryId}: ${reg.name}` : rid}</span>
                            <X size={12} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="relative">
                    <Search
                      size={14}
                      aria-hidden="true"
                      className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
                    />
                    <input
                      type="search"
                      role="searchbox"
                      aria-label={t("directionUI.search")}
                      placeholder={t("directionUI.search")}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background pl-8 pr-3 text-body-sm text-foreground placeholder:text-muted"
                    />
                  </div>

                  <div className="max-h-44 overflow-y-auto rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background">
                    {filteredRegions.length === 0 ? (
                      <p className="px-3 py-2.5 text-body-sm text-muted">
                        {t("directionUI.noMatches")}
                      </p>
                    ) : (
                      <div className="grid divide-y divide-card-border/50 sm:grid-cols-2">
                        {filteredRegions.map((r) => {
                          const checked = regions.includes(r.id);
                          const atLimit = !checked && regions.length >= 8;
                          return (
                            <button
                              key={r.id}
                              type="button"
                              aria-label={`${r.countryId}: ${r.name}`}
                              aria-pressed={checked}
                              disabled={atLimit}
                              onClick={() => toggleRegion(r.id)}
                              className={`flex items-center justify-between gap-2 px-3 py-1.5 text-left text-body-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                                checked
                                  ? "bg-primary/10 font-medium text-foreground"
                                  : "text-muted hover:bg-card-elevated/60 hover:text-foreground"
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span
                                  aria-hidden="true"
                                  className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                                    checked
                                      ? "border-primary bg-primary text-primary-foreground"
                                      : "border-card-border bg-card-elevated"
                                  }`}
                                >
                                  {checked && <Check size={10} strokeWidth={2.75} />}
                                </span>
                                <span className="truncate">{r.name}</span>
                              </span>
                              <span className="shrink-0 font-mono text-body-sm text-muted/70">
                                {r.countryId}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Performance KPI Goal */}
                {npp && (
                  <MandateKpiSection
                    draft={kpiDraft}
                    compensationTier={payPolicy.compensationTier}
                    onChange={setKpiDraft}
                  />
                )}

                {/* Compensation Tier & Financial Guardrails */}
                {npp && (
                  <div className="space-y-4 border-t border-card-border pt-4">
                    <CompensationTierPicker
                      value={payPolicy.compensationTier}
                      onChange={(compensationTier) => {
                        setPayPolicy((prev) => ({ ...prev, compensationTier }));
                        setPolicyDirty(true);
                      }}
                    />

                    <div className="space-y-2">
                      <span className="block text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                        {t("mandate.financialGuardrailsTitle")}
                      </span>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <label className="block text-body-sm text-muted">
                            {t("mandate.dividendFloorLabel")}
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={5}
                              value={payPolicy.dividendFloor}
                              onChange={(e) =>
                                setPayPolicy((prev) => ({ ...prev, dividendFloor: e.target.value }))
                              }
                              className="mt-1 block h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2.5 font-mono text-body-sm tabular-nums text-foreground"
                            />
                          </label>
                          <div className="flex flex-wrap gap-1">
                            {[0, 15, 25, 50].map((pct) => (
                              <button
                                key={pct}
                                type="button"
                                onClick={() =>
                                  setPayPolicy((prev) => ({ ...prev, dividendFloor: String(pct) }))
                                }
                                className={`rounded border px-2 py-0.5 font-mono text-body-sm tabular-nums ${
                                  Number(payPolicy.dividendFloor) === pct
                                    ? "border-primary bg-primary/15 text-foreground"
                                    : "border-card-border bg-background text-muted hover:text-foreground"
                                }`}
                              >
                                {pct}%
                              </button>
                            ))}
                          </div>
                        </div>
                        <label className="block text-body-sm text-muted">
                          {t("mandate.autoAcceptPayLabel")}
                          <input
                            type="number"
                            min={0}
                            max={50}
                            step={1}
                            placeholder={t("mandate.autoAcceptPayDefault")}
                            value={payPolicy.autoAcceptPct}
                            onChange={(e) => {
                              setPayPolicy((prev) => ({ ...prev, autoAcceptPct: e.target.value }));
                              setPolicyDirty(true);
                            }}
                            className="mt-1 block h-8 w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2.5 font-mono text-body-sm tabular-nums text-foreground"
                          />
                        </label>
                      </div>
                    </div>
                  </div>
                )}
              </fieldset>
            )}

            {tab === "permissions" && npp && (
              <fieldset className="min-w-0 space-y-5" disabled={busy}>
                <div className="space-y-2">
                  <p className="text-body-sm text-muted">{t("mandate.gatesHelp")}</p>
                  <div className="flex flex-wrap gap-1.5">
                    <SmallButton
                      type="button"
                      onClick={() => {
                        setActions({ ...GATE_BUNDLES.allAllow });
                        setPolicyDirty(true);
                      }}
                    >
                      {t("mandate.gateBundleAllAllow")}
                    </SmallButton>
                    <SmallButton
                      type="button"
                      onClick={() => {
                        setActions({ ...GATE_BUNDLES.freezeGrowth });
                        setPolicyDirty(true);
                      }}
                    >
                      {t("mandate.gateBundleFreezeGrowth")}
                    </SmallButton>
                    <SmallButton
                      type="button"
                      onClick={() => {
                        setActions({ ...GATE_BUNDLES.cashCowLock });
                        setPolicyDirty(true);
                      }}
                    >
                      {t("mandate.gateBundleCashCow")}
                    </SmallButton>
                    <SmallButton
                      type="button"
                      onClick={() => {
                        setActions({});
                        setSectorTypes([]);
                        setCountryIds([]);
                        setPolicyDirty(true);
                      }}
                    >
                      {t("mandate.gateBundleReset")}
                    </SmallButton>
                  </div>
                </div>

                <div className="space-y-4">
                  {PERMISSION_GROUPS.map((group) => (
                    <div
                      key={group.id}
                      className="rounded-[calc(var(--corp-rad,6px)-1px)] border border-card-border bg-background"
                    >
                      <div className="border-b border-card-border px-3 py-2">
                        <h4 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                          {t("mandate.gateGroups." + group.id)}
                        </h4>
                      </div>
                      <div className="divide-y divide-card-border/60">
                        {group.actions.map((act) => {
                          const current = actions[act] ?? "allow";
                          return (
                            <div
                              key={act}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                            >
                              <span className="text-body-sm font-medium text-foreground">
                                {t("mandate.actionsList." + act)}
                              </span>
                              <div className={PILL_TRACK}>
                                {PERMISSIONS.map((perm) => (
                                  <button
                                    key={perm}
                                    type="button"
                                    aria-pressed={current === perm}
                                    className={gatePillClass(current === perm, perm)}
                                    onClick={() => {
                                      setActions((prev) => ({ ...prev, [act]: perm }));
                                      setPolicyDirty(true);
                                    }}
                                  >
                                    {t("mandate.permissions." + perm)}
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Optional Industry & Country Scope Allowlists */}
                <details className="rounded-[calc(var(--corp-rad,6px)-1px)] border border-card-border bg-background px-3 py-2.5">
                  <summary className="cursor-pointer text-body-sm font-semibold text-foreground">
                    {t("mandate.scopeRestrictionsTitle")}
                    {(sectorTypes.length > 0 || countryIds.length > 0) && (
                      <span className="ml-2 font-mono text-gold">
                        ({sectorTypes.length + countryIds.length})
                      </span>
                    )}
                  </summary>
                  <div className="mt-3 space-y-3 border-t border-card-border pt-3">
                    <div className="space-y-1.5">
                      <span className="block text-body-sm text-muted">
                        {t("mandate.allowedIndustriesHelp")}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {OPERATING_SECTOR_TYPES.map((st) => {
                          const active = sectorTypes.includes(st);
                          return (
                            <button
                              key={st}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                setSectorTypes((prev) =>
                                  prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st]
                                );
                                setPolicyDirty(true);
                              }}
                              className={`rounded-full border px-2.5 py-0.5 text-body-sm capitalize transition-colors ${
                                active
                                  ? "border-primary bg-primary text-primary-foreground font-medium"
                                  : "border-card-border bg-card text-muted hover:text-foreground"
                              }`}
                            >
                              {st.replaceAll("_", " ")}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {availableCountries.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="block text-body-sm text-muted">
                          {t("mandate.allowedCountriesHelp")}
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {availableCountries.map((cid) => {
                            const active = countryIds.includes(cid);
                            return (
                              <button
                                key={cid}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  setCountryIds((prev) =>
                                    prev.includes(cid)
                                      ? prev.filter((x) => x !== cid)
                                      : [...prev, cid]
                                  );
                                  setPolicyDirty(true);
                                }}
                                className={`rounded-full border px-2.5 py-0.5 font-mono text-body-sm transition-colors ${
                                  active
                                    ? "border-primary bg-primary text-primary-foreground font-medium"
                                    : "border-card-border bg-card text-muted hover:text-foreground"
                                }`}
                              >
                                {cid}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              </fieldset>
            )}

            {tab === "executive" && npp && (
              <ExecutivePickerPanel
                member={m}
                busy={busy}
                onAppointed={async () => {
                  await onRefresh?.();
                  close();
                }}
              />
            )}

            {tab === "pay" && hasOpenDemand && (
              <PayReviewPanel member={m} busy={busy} save={save} onDone={close} />
            )}
          </div>

          {/* Sticky Bottom Footer */}
          {showSaveFooter && (
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-card-border bg-card px-4 py-3 sm:px-5">
              <div>
                {npp &&
                  (m.direction || m.operatorPolicy || (m.parentDividendFloorPct ?? 0) > 0) && (
                    <SmallButton
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReturnControl()}
                    >
                      {t("mandate.returnControl")}
                    </SmallButton>
                  )}
              </div>
              <div className="flex items-center gap-2">
                <SmallButton type="button" disabled={busy} onClick={close}>
                  {t("directionUI.cancel")}
                </SmallButton>
                <SmallButton type="submit" tone="primary" disabled={busy}>
                  {t(npp ? "saveDirection" : "directionUI.send")}
                </SmallButton>
              </div>
            </footer>
          )}
        </form>
      </div>
    </div>
  );
}
