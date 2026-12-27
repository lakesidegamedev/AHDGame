"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Slider } from "@/components/ui/Slider";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import {
  MAX_ESCALATION_PERCENT,
  MAX_SUPPLY_PERCENT,
  OMNIBUS_PRESET_ANNUAL_RATES,
  OMNIBUS_QUICK_SET_PERCENTS,
  OMNIBUS_YEARS,
  type SupplyEscalation,
  type SupplyPlan,
} from "@/lib/appropriations/rules";
import {
  scaleLineBonuses,
  summarizeNationalBonusImpacts,
} from "@/lib/appropriations/rules/bonuses";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import {
  MAX_AMENDMENT_NOTE_LENGTH,
  normalizeSupplyEscalation,
  type ChamberApprovedRevision,
  type OmnibusAmendmentRecord,
  type OmnibusChamber,
} from "@/lib/appropriations/rules/amendments";
import type { NationalBudgetProfile } from "@/lib/appropriations/rules/countryBudgetProfile";
import { projectSupplyStatement, type SupplyStatement } from "@/lib/appropriations/rules/statement";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent } from "@/lib/ui/numbers";
import { formatBudgetAmount } from "./supplyMoneyFormat";
import {
  BonusImpactPills,
  EffectStrengthMeter,
  NationalMetricImpactPanel,
} from "./BonusImpactPills";
import { usesCompactBudgetScale } from "./supplyMoneyFormat";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

interface OmnibusAmendmentPanelProps {
  billId: string;
  currentChamber: string;
  status: string;
  plan: SupplyPlan;
  statement?: SupplyStatement;
  budgetProfile?: NationalBudgetProfile;
  amendmentRevision: number;
  chamberApprovedRevision?: ChamberApprovedRevision;
  pingPongRound: number;
  amendments: OmnibusAmendmentRecord[];
  canAmend: boolean;
  blockedReason?: string | null;
  onAmended: () => Promise<void> | void;
}

const control =
  "rounded-lg border border-card-border bg-background px-3 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none";

function chamberTitle(chamber: OmnibusChamber): string {
  return chamber === "house" ? "House" : "Senate";
}

function validRate(value: string): boolean {
  return /^\d+$/.test(value) && Number(value) >= 0 && Number(value) <= MAX_SUPPLY_PERCENT;
}

function sliderVariantForPercent(percent: number): "error" | "warning" | "primary" | "success" {
  if (percent < 50) return "error";
  if (percent < 100) return "warning";
  if (percent > 100) return "success";
  return "primary";
}

function formatMoney(
  value: number | null | undefined,
  currencyCode: string,
  inMillions: boolean,
  unavailableLabel: string
): string {
  if (inMillions) return formatBudgetAmount(value, currencyCode, true);
  if (value === null || value === undefined || !Number.isFinite(value)) return unavailableLabel;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currencyCode,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 2,
  }).format(value);
}

export function OmnibusAmendmentPanel({
  billId,
  currentChamber,
  status,
  plan,
  statement,
  budgetProfile,
  amendmentRevision,
  chamberApprovedRevision,
  pingPongRound,
  amendments,
  canAmend,
  blockedReason,
  onAmended,
}: OmnibusAmendmentPanelProps) {
  const t = useTranslations("appropriations.amendments");
  const describeEscalation = (escalation: SupplyEscalation | undefined): string => {
    const normalized = normalizeSupplyEscalation(escalation);
    if (normalized.mode === "none") return t("escalationFlat");
    if (normalized.mode === "economic") return t("escalationEconomic");
    return t("escalationPreset", { percent: normalized.annualPercent });
  };
  const lowerKey = budgetProfile?.originChamberKey ?? "house";
  const lowerName = budgetProfile?.originChamberName ?? "House of Representatives";
  const lowerShort = budgetProfile?.originChamberShortName ?? "House";
  const upperKey = budgetProfile ? budgetProfile.upperChamberKey : "senate";
  const upperName = budgetProfile?.upperChamberName ?? "United States Senate";
  const upperShort = budgetProfile?.upperChamberShortName ?? "Senate";
  const bicameral = budgetProfile ? budgetProfile.bicameralVoting : true;
  const durationYears = plan.durationYears ?? budgetProfile?.durationYears ?? OMNIBUS_YEARS;
  const shortMeasureNoun = budgetProfile?.cosmetic.shortMeasureNoun ?? "omnibus";
  const isUsFloorLeaders =
    (budgetProfile?.amendmentAuthorityMode ?? "us_floor_leaders") === "us_floor_leaders";
  const chamberLabel = (chamber: OmnibusChamber): string => {
    if (chamber === lowerKey) return lowerShort;
    if (upperKey && chamber === upperKey) return upperShort;
    return chamberTitle(chamber);
  };
  const [editorOpen, setEditorOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const initialEsc = normalizeSupplyEscalation(plan.escalation);
  const [autoIncreaseEnabled, setAutoIncreaseEnabled] = useState(initialEsc.mode !== "none");
  const [autoIncreaseMode, setAutoIncreaseMode] = useState<"economic" | "preset">(
    initialEsc.mode === "preset" ? "preset" : "economic"
  );
  const [presetAnnualRate, setPresetAnnualRate] = useState(
    initialEsc.mode === "preset" ? String(initialEsc.annualPercent) : "3"
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  const editableLines = useMemo(
    () => (statement?.lines ?? []).filter((line) => line.editable && line.programId),
    [statement]
  );

  const activeChamber: OmnibusChamber | null =
    status === "active" && currentChamber === lowerKey
      ? lowerKey
      : bicameral && upperKey && status === "active_other" && currentChamber === upperKey
        ? upperKey
        : null;

  const validPreset =
    /^\d+$/.test(presetAnnualRate) &&
    Number(presetAnnualRate) >= 1 &&
    Number(presetAnnualRate) <= MAX_ESCALATION_PERCENT;

  const draftEscalation: SupplyEscalation = useMemo(
    () =>
      !autoIncreaseEnabled
        ? { mode: "none" }
        : autoIncreaseMode === "economic"
          ? { mode: "economic" }
          : { mode: "preset", annualPercent: validPreset ? Number(presetAnnualRate) : 3 },
    [autoIncreaseEnabled, autoIncreaseMode, validPreset, presetAnnualRate]
  );

  const draftPlan: SupplyPlan = useMemo(() => {
    const lines = editableLines.map((line) => {
      const id = line.programId!;
      const raw = edits[id];
      const base = line.proposedPercent ?? line.currentPeriodPercent ?? 100;
      const percent = raw !== undefined && validRate(raw) ? Number(raw) : base;
      return { programId: id, percent };
    });
    return {
      kind: "omnibus",
      periodStart: plan.periodStart,
      durationYears: plan.durationYears ?? OMNIBUS_YEARS,
      escalation: draftEscalation,
      lines,
    };
  }, [editableLines, edits, plan.periodStart, plan.durationYears, draftEscalation]);

  const draftPreview = useMemo(
    () => (statement && editorOpen ? projectSupplyStatement(statement, draftPlan) : null),
    [statement, editorOpen, draftPlan]
  );

  const draftImpacts = useMemo(
    () => (draftPreview ? summarizeNationalBonusImpacts(draftPreview.lines) : []),
    [draftPreview]
  );

  const previewById = useMemo(
    () => new Map((draftPreview?.lines ?? []).map((line) => [line.id, line])),
    [draftPreview]
  );

  function setAllSliders(percent: number) {
    setError("");
    const next: Record<string, string> = {};
    for (const line of editableLines) {
      if (line.programId) next[line.programId] = String(percent);
    }
    setEdits(next);
  }

  function resetEditorToBill() {
    setError("");
    setEdits({});
    const esc = normalizeSupplyEscalation(plan.escalation);
    setAutoIncreaseEnabled(esc.mode !== "none");
    setAutoIncreaseMode(esc.mode === "preset" ? "preset" : "economic");
    setPresetAnnualRate(esc.mode === "preset" ? String(esc.annualPercent) : "3");
    setNote("");
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canAmend || busy) return;
    const badLine = editableLines.find((line) => {
      const val = edits[line.programId!];
      return val !== undefined && !validRate(val);
    });
    if (badLine) {
      setError(t("invalidRate", { max: MAX_SUPPLY_PERCENT, title: badLine.title }));
      return;
    }
    if (autoIncreaseEnabled && autoIncreaseMode === "preset" && !validPreset) {
      setError(t("invalidEscalation", { max: MAX_ESCALATION_PERCENT }));
      return;
    }
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const res = await fetch(`/api/congress/bills/${billId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "amend_omnibus",
          lines: draftPlan.lines,
          escalation: draftEscalation,
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(apiErrorText(body, t("applyError")));
        return;
      }
      setFeedback(body.message ?? t("applySuccessFallback"));
      setEditorOpen(false);
      setEdits({});
      setNote("");
      await onAmended();
    } catch {
      setError(t("networkError"));
    } finally {
      setBusy(false);
    }
  }

  const term = search.trim().toLowerCase();
  const visibleEditableLines = useMemo(() => {
    const sorted = [...editableLines].sort((a, b) => {
      const aPriced = a.baselineAnnual !== null ? 0 : 1;
      const bPriced = b.baselineAnnual !== null ? 0 : 1;
      if (aPriced !== bPriced) return aPriced - bPriced;
      return (b.baselineAnnual ?? 0) - (a.baselineAnnual ?? 0);
    });
    if (!term) return sorted;
    return sorted.filter(
      (line) =>
        line.title.toLowerCase().includes(term) ||
        line.category.toLowerCase().includes(term) ||
        (line.domain ?? "").toLowerCase().includes(term)
    );
  }, [editableLines, term]);

  const lowerRev = chamberApprovedRevision?.[lowerKey];
  const upperRev = upperKey ? chamberApprovedRevision?.[upperKey] : undefined;
  const currency = statement?.currencyCode ?? "USD";
  const inMillions = usesCompactBudgetScale(statement?.baselineTotal);
  const budgetFmt = useBudgetCurrencyFormat(currency);
  const formatPreviewMoney = (value: number | null | undefined, unavailableLabel: string) => {
    if (inMillions) {
      return budgetFmt.formatCompact(value, { compactScale: true, unavailableLabel });
    }
    if (value === null || value === undefined || !Number.isFinite(value)) return unavailableLabel;
    const converted = budgetFmt.convertLocalToDisplay(value);
    const sign = converted < 0 ? "-" : "";
    return `${sign}${budgetFmt.displaySymbol}${Math.abs(converted).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };
  const originalDraftLabel = budgetProfile
    ? t("originalExecutiveDraft", {
        executive: budgetProfile.executiveTitle.toLowerCase(),
        noun: shortMeasureNoun,
      })
    : t("originalPresidentialDraft");

  return (
    <section
      aria-label={t("sectionAria")}
      className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
    >
      {/* Header band */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-card-border px-5 py-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
            <h2 className="text-body-lg font-semibold text-foreground">
              {bicameral ? t("headingBicameral") : t("headingUnicameral")}
            </h2>
          </div>
          <p className="text-body-sm text-muted">
            {t("currentText")}{" "}
            <strong className="font-semibold text-foreground">
              {amendmentRevision === 0
                ? originalDraftLabel
                : t("revision", { rev: amendmentRevision })}
            </strong>
            {bicameral && pingPongRound > 0 ? t("roundTrip", { round: pingPongRound }) : ""}
            {" · "}
            {t("chamberApproved", { chamber: lowerShort })}{" "}
            <strong className="font-semibold text-foreground">
              {lowerRev !== undefined ? t("revShort", { rev: lowerRev }) : t("pending")}
            </strong>
            {bicameral && upperKey && (
              <>
                {" · "}
                {t("chamberApproved", { chamber: upperShort })}{" "}
                <strong className="font-semibold text-foreground">
                  {upperRev !== undefined ? t("revShort", { rev: upperRev }) : t("pending")}
                </strong>
              </>
            )}
          </p>
        </div>

        {canAmend && statement && (
          <button
            type="button"
            onClick={() => {
              if (!editorOpen) resetEditorToBill();
              setEditorOpen((open) => !open);
            }}
            className="rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
          >
            {editorOpen ? t("closeEditor") : t("openEditor")}
          </button>
        )}
      </div>

      {/* Chamber reconciliation status strip */}
      <div
        className={`grid grid-cols-1 gap-px border-b border-card-border bg-card-border ${
          bicameral && upperKey ? "sm:grid-cols-3" : "sm:grid-cols-2"
        }`}
      >
        <div className="bg-card px-5 py-2.5">
          <div className="text-body-sm font-medium text-muted">{lowerName}</div>
          <div className="mt-0.5 flex items-center gap-2">
            <span
              className={`font-mono text-body-sm font-semibold tabular-nums ${
                lowerRev === amendmentRevision && lowerRev !== undefined
                  ? "text-success"
                  : activeChamber === lowerKey
                    ? "text-primary"
                    : "text-muted"
              }`}
            >
              {lowerRev !== undefined
                ? lowerRev === amendmentRevision
                  ? t("aligned", { rev: lowerRev })
                  : t("reVoteNeeded", { rev: lowerRev })
                : activeChamber === lowerKey
                  ? t("votingNow")
                  : t("pending")}
            </span>
          </div>
        </div>
        {bicameral && upperKey && (
          <div className="bg-card px-5 py-2.5">
            <div className="text-body-sm font-medium text-muted">{upperName}</div>
            <div className="mt-0.5 flex items-center gap-2">
              <span
                className={`font-mono text-body-sm font-semibold tabular-nums ${
                  upperRev === amendmentRevision && upperRev !== undefined
                    ? "text-success"
                    : activeChamber === upperKey
                      ? "text-primary"
                      : "text-muted"
                }`}
              >
                {upperRev !== undefined
                  ? upperRev === amendmentRevision
                    ? t("aligned", { rev: upperRev })
                    : t("reVoteNeeded", { rev: upperRev })
                  : activeChamber === upperKey
                    ? t("votingNow")
                    : t("pending")}
              </span>
            </div>
          </div>
        )}
        <div className="bg-card px-5 py-2.5">
          <div className="text-body-sm font-medium text-muted">{t("bargainLabel")}</div>
          <div className="mt-0.5 text-body-sm font-medium text-foreground">{t("bargainValue")}</div>
        </div>
      </div>

      <div className="space-y-4 px-5 py-4">
        <p className="text-body-sm text-muted">
          {t("rulesSummary", {
            authority: isUsFloorLeaders
              ? t("sittingMajorityLeader")
              : `the ${budgetProfile?.amendmentAuthorityLabel ?? t("largestPartyLeader")}`,
          })}
          {bicameral ? t("rulesBicameralAddon") : ""}
        </p>

        {blockedReason && (
          <p
            role="status"
            className="rounded-lg border border-card-border bg-card-elevated/40 px-3.5 py-2 text-body-sm text-muted"
          >
            {blockedReason}
          </p>
        )}

        {feedback && (
          <p
            role="status"
            className="rounded-lg border border-success/40 bg-success/10 px-3.5 py-2 text-body-sm font-medium text-success"
          >
            {feedback}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-lg border border-error/40 bg-error/10 px-3.5 py-2 text-body-sm font-medium text-error"
          >
            {error}
          </p>
        )}

        {editorOpen && canAmend && statement && activeChamber && (
          <form
            onSubmit={handleSubmit}
            className="space-y-4 rounded-xl border border-primary/40 bg-background p-4 sm:p-5"
          >
            <div className="space-y-1">
              <h3 className="text-body-lg font-semibold text-foreground">
                {isUsFloorLeaders
                  ? t("editorTitleUs", { chamber: chamberLabel(activeChamber) })
                  : t("editorTitleGeneral", { chamber: chamberLabel(activeChamber) })}
              </h3>
              <p className="text-body-sm text-muted">
                {t("editorSubtitle", { chamber: chamberLabel(activeChamber) })}
              </p>
            </div>

            {/* Quick-set pill bar */}
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                {t("setAllSliders")}
              </span>
              <div className={`${PILL_TRACK} flex-wrap`}>
                {OMNIBUS_QUICK_SET_PERCENTS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    disabled={busy}
                    className={`px-3 py-1 font-mono text-body-sm tabular-nums ${pillClass(false)}`}
                    onClick={() => setAllSliders(pct)}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busy}
                className="rounded-full border border-card-border bg-card px-3 py-1 text-body-sm font-medium text-muted hover:text-foreground"
                onClick={resetEditorToBill}
              >
                {t("resetToBill")}
              </button>
            </div>

            {/* Annual escalation controls */}
            <div className="space-y-2 rounded-lg border border-card-border bg-card p-3">
              <label className="inline-flex cursor-pointer items-center gap-2 text-body-sm font-medium">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded accent-primary"
                  checked={autoIncreaseEnabled}
                  disabled={busy}
                  onChange={(e) => setAutoIncreaseEnabled(e.target.checked)}
                />
                <span>{t("autoIncreaseYears", { years: durationYears })}</span>
              </label>

              {autoIncreaseEnabled && (
                <div className="flex flex-wrap items-center gap-4 pt-1 text-body-sm">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="radio"
                      name="amend-esc-mode"
                      className="accent-primary"
                      checked={autoIncreaseMode === "economic"}
                      disabled={busy}
                      onChange={() => setAutoIncreaseMode("economic")}
                    />
                    <span>
                      {t("gdpInflation")}
                      {statement.economicEscalationRate != null
                        ? ` (${formatPercent(statement.economicEscalationRate, 1)}/yr)`
                        : ""}
                    </span>
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="radio"
                      name="amend-esc-mode"
                      className="accent-primary"
                      checked={autoIncreaseMode === "preset"}
                      disabled={busy}
                      onChange={() => setAutoIncreaseMode("preset")}
                    />
                    <span>{t("presetPerYear")}</span>
                  </label>
                  {autoIncreaseMode === "preset" && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className={`${PILL_TRACK} flex-wrap`}>
                        {OMNIBUS_PRESET_ANNUAL_RATES.map((rate) => (
                          <button
                            key={rate}
                            type="button"
                            disabled={busy}
                            onClick={() => setPresetAnnualRate(String(rate))}
                            className={`px-2 py-0.5 font-mono text-body-sm tabular-nums ${pillClass(
                              presetAnnualRate === String(rate)
                            )}`}
                          >
                            +{rate}%
                          </button>
                        ))}
                      </div>
                      <input
                        aria-label={t("customEscalationAria")}
                        type="number"
                        min={1}
                        max={MAX_ESCALATION_PERCENT}
                        step={1}
                        value={presetAnnualRate}
                        disabled={busy}
                        onChange={(e) => setPresetAnnualRate(e.target.value)}
                        className={`${control} w-16 px-2 py-1 text-right font-mono text-body-sm`}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Live reconciled spending preview */}
            {draftPreview && (
              <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-card-border bg-card-border sm:grid-cols-3">
                <div className="bg-card px-3.5 py-2.5">
                  <dt className="text-body-sm text-muted">{t("amendedYear1Total")}</dt>
                  <dd className="mt-0.5 font-mono text-body-lg font-bold tabular-nums text-foreground">
                    {formatPreviewMoney(draftPreview.proposedTotal, t("unavailable"))}
                  </dd>
                </div>
                <div className="bg-card px-3.5 py-2.5">
                  <dt className="text-body-sm text-muted">
                    {t("amendedMultiYearTotal", { years: durationYears })}
                  </dt>
                  <dd className="mt-0.5 font-mono text-body-lg font-bold tabular-nums text-gold">
                    {formatPreviewMoney(
                      draftPreview.multiYearSchedule?.fourYearTotal,
                      t("unavailable")
                    )}
                  </dd>
                </div>
                <div className="bg-card px-3.5 py-2.5">
                  <dt className="text-body-sm text-muted">{t("escalationLabel")}</dt>
                  <dd className="mt-0.5 text-body-sm font-semibold text-foreground">
                    {describeEscalation(draftEscalation)}
                  </dd>
                </div>
              </dl>
            )}

            {draftImpacts.length > 0 && (
              <NationalMetricImpactPanel impacts={draftImpacts} title={t("impactPreviewTitle")} />
            )}

            {/* Program slider rows */}
            <div className="space-y-2">
              <input
                type="search"
                aria-label={t("filterProgramsAria")}
                placeholder={t("searchPlaceholder")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={`${control} w-full`}
              />
              <div className="max-h-96 divide-y divide-card-border overflow-y-auto rounded-lg border border-card-border bg-card">
                {visibleEditableLines.map((line) => {
                  const id = line.programId!;
                  const basePct = line.proposedPercent ?? line.currentPeriodPercent ?? 100;
                  const raw = edits[id] ?? String(basePct);
                  const numeric = validRate(raw) ? Number(raw) : basePct;
                  const effStrength = appropriationEffectStrength(numeric / 100);
                  const previewLine = previewById.get(line.id) ?? {
                    ...line,
                    proposedPercent: numeric,
                  };
                  const scaledBonuses = scaleLineBonuses(previewLine);
                  return (
                    <div
                      key={line.id}
                      className="flex flex-col gap-2.5 px-3.5 py-3 md:flex-row md:items-center md:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-body-sm font-semibold text-foreground">
                            {line.title}
                          </span>
                          <span className="text-body-sm text-muted">
                            {t("billPercent", {
                              category: line.domain ?? line.category,
                              pct: basePct,
                            })}
                          </span>
                        </div>
                        <BonusImpactPills bonuses={scaledBonuses} compact />
                      </div>
                      <div className="w-full shrink-0 space-y-1 md:w-64">
                        <div className="flex items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <Slider
                              aria-label={t("amendSliderAria", { title: line.title })}
                              min={0}
                              max={MAX_SUPPLY_PERCENT}
                              step={1}
                              disabled={busy}
                              variant={sliderVariantForPercent(numeric)}
                              value={numeric}
                              onChange={(e) =>
                                setEdits((prev) => ({ ...prev, [id]: e.target.value }))
                              }
                            />
                          </div>
                          <input
                            aria-label={t("amendRateAria", { title: line.title })}
                            type="number"
                            min={0}
                            max={MAX_SUPPLY_PERCENT}
                            step={1}
                            disabled={busy}
                            value={raw}
                            onChange={(e) =>
                              setEdits((prev) => ({ ...prev, [id]: e.target.value }))
                            }
                            className={`${control} w-16 px-2 py-1 text-right font-mono text-body-sm`}
                          />
                          <span className="text-body-sm text-muted">%</span>
                        </div>
                        <EffectStrengthMeter
                          fundingPercent={numeric}
                          effectStrength={effStrength}
                          compact
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <label className="block space-y-1 text-body-sm font-medium text-muted">
              {t("noteLabel")}
              <input
                type="text"
                maxLength={MAX_AMENDMENT_NOTE_LENGTH}
                placeholder={t("notePlaceholder")}
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
                className={`${control} w-full`}
              />
            </label>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditorOpen(false)}
                className="rounded-lg border border-card-border bg-card px-4 py-2 text-body-sm font-medium text-foreground hover:bg-card-elevated"
              >
                {t("cancel")}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {busy ? t("applying") : t("applyButton")}
              </button>
            </div>
          </form>
        )}

        {amendments.length > 0 && (
          <div className="space-y-2.5 border-t border-card-border pt-4">
            <h3 className="text-body-lg font-semibold uppercase tracking-wider text-muted">
              {t("historyHeading", { count: amendments.length })}
            </h3>
            <ol className="space-y-2.5">
              {amendments.map((item) => (
                <li
                  key={item.revision}
                  className="space-y-1.5 rounded-lg border border-card-border bg-card-elevated/30 px-4 py-3 text-body-sm"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {isUsFloorLeaders
                        ? t("historyItemUs", {
                            rev: item.revision,
                            chamber: chamberLabel(item.chamber),
                            name: item.amendedByName,
                          })
                        : t("historyItemGeneral", {
                            rev: item.revision,
                            chamber: chamberLabel(item.chamber),
                            name: item.amendedByName,
                          })}
                    </span>
                    <span className="font-mono text-body-sm text-muted tabular-nums">
                      {t("turn", { turn: item.amendedOnTurn })}
                    </span>
                  </div>
                  {item.note && <p className="italic text-muted">&ldquo;{item.note}&rdquo;</p>}
                  {item.changedLines.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {item.changedLines.map((line) => (
                        <span
                          key={line.programId}
                          className="rounded-md border border-card-border bg-card px-2 py-0.5 font-mono text-body-sm tabular-nums"
                        >
                          {t("lineChange", {
                            title: line.title,
                            from: line.fromPercent,
                            to: line.toPercent,
                          })}
                        </span>
                      ))}
                    </div>
                  )}
                  {(item.previousEscalation.mode !== item.newEscalation.mode ||
                    (item.previousEscalation.mode === "preset" &&
                      item.newEscalation.mode === "preset" &&
                      item.previousEscalation.annualPercent !==
                        item.newEscalation.annualPercent)) && (
                    <p className="text-body-sm text-muted">
                      {t("escalationChange", {
                        from: describeEscalation(item.previousEscalation),
                        to: describeEscalation(item.newEscalation),
                      })}
                    </p>
                  )}
                  {item.whipSummary && (
                    <p className="text-body-sm font-medium text-primary">
                      {t("whipSummary", {
                        party: item.whipSummary.partyName ?? item.whipSummary.partyId,
                        fell: item.whipSummary.fellInLine,
                        ignoredPart:
                          item.whipSummary.ignored > 0
                            ? t("whipIgnored", { count: item.whipSummary.ignored })
                            : "",
                        notifiedPart:
                          item.whipSummary.notifiedPlayers > 0
                            ? t("whipNotified", { count: item.whipSummary.notifiedPlayers })
                            : "",
                      })}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}
