"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useGameEvents } from "@/hooks/useGameEvents";
import { Slider } from "@/components/ui/Slider";
import { AppropriationsMasthead } from "@/components/budget/AppropriationsMasthead";
import {
  EffectStrengthMeter,
  NationalMetricImpactPanel,
} from "@/components/budget/BonusImpactPills";
import {
  OmnibusControlsRibbon,
  type OmnibusWorkbenchTab,
} from "@/components/budget/OmnibusControlsRibbon";
import { OmnibusProgramStarter } from "@/components/budget/OmnibusProgramStarter";
import { OmnibusRevenuePanel } from "@/components/budget/OmnibusRevenuePanel";
import { OmnibusSubsidyPanel } from "@/components/budget/OmnibusSubsidyPanel";
import { SupplyExpirationBanner } from "@/components/budget/SupplyExpirationBanner";
import { SupplyStatementTable } from "@/components/budget/SupplyStatementTable";
import {
  MAX_ESCALATION_PERCENT,
  MAX_SUPPLY_PERCENT,
  OMNIBUS_QUICK_SET_PERCENTS,
  OMNIBUS_YEARS,
  type SupplyEscalation,
  type SupplyPlan,
} from "@/lib/appropriations/rules";
import { summarizeNationalBonusImpacts } from "@/lib/appropriations/rules/bonuses";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import {
  buildOmnibusFiscalSummary,
  startedProgramStatementLines,
  subsidyKey,
  type OmnibusProgramStart,
  type OmnibusSubsidyChange,
  type OmnibusTaxChange,
  type OmnibusTaxType,
} from "@/lib/appropriations/rules/fiscalPackage";
import { projectSupplyStatement } from "@/lib/appropriations/rules/statement";
import {
  nationalOmnibusBillSummary,
  nationalOmnibusBillTitle,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { usOmnibusBillTitle, usesUSAppropriations } from "@/lib/countries/us/appropriations";
import { supplyDocketUrl, type SupplyDocketView } from "@/lib/appropriations/docketView";
import { PresidentialDelegationCard } from "./PresidentialDelegationCard";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  legislatureApiUrl,
  legislatureUrl,
  regionApiSubUrl,
  regionLegislatureUrl,
  regionStateBillUrl,
} from "@/lib/urls";

const inputClass =
  "rounded-lg border border-card-border bg-background px-2 py-1 font-mono text-body-sm text-foreground tabular-nums focus:border-primary focus:outline-none";

function sliderVariantForPercent(percent: number): "error" | "warning" | "primary" | "success" {
  if (percent < 50) return "error";
  if (percent < 100) return "warning";
  if (percent > 100) return "success";
  return "primary";
}

interface OmnibusDraftState {
  activeTab: OmnibusWorkbenchTab;
  periodStart: number;
  kind: "annual" | "continuation" | "omnibus";
  autoIncreaseEnabled: boolean;
  autoIncreaseMode: "economic" | "preset";
  presetAnnualRate: string;
  edits: Record<string, string>;
  sponsorIndex: number;
  taxEdits: Partial<Record<OmnibusTaxType, number>>;
  cancelledIds: string[];
  startedPrograms: OmnibusProgramStart[];
  subsidyEdits: Record<string, OmnibusSubsidyChange>;
  importedLabel: string;
}

interface SubmitState {
  busy: boolean;
  error: string;
  risk: boolean;
  billId: string;
}

export function SupplyDocket({ countryId, stateId }: { countryId: string; stateId?: string }) {
  const t = useTranslations("appropriations.docket");
  const [view, setView] = useState<SupplyDocketView | null>(null);
  const [error, setError] = useState("");
  const [needsLogin, setNeedsLogin] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useGameEvents(reload, ["turn_complete", "bill_enacted"]);

  useEffect(() => {
    let active = true;
    const endpoint =
      `/api/country/${countryId.toLowerCase()}/appropriations` +
      (stateId ? `?state=${encodeURIComponent(stateId)}` : "");
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: "no-store" });
        const body = await response.json();
        if (active) setNeedsLogin(response.status === 401);
        if (!response.ok) throw new Error(apiErrorText(body, t("loadError")));
        if (active) {
          setView(body);
          setError("");
        }
      } catch (cause) {
        if (active) {
          setView(null);
          setError(cause instanceof Error ? cause.message : t("loadError"));
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [countryId, stateId, revision, t]);

  const legislature = stateId
    ? regionLegislatureUrl(countryId, stateId)
    : legislatureUrl(countryId);

  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/40 bg-error/10 px-4 py-3 text-body-sm text-error"
        >
          <span>{error}</span>
          {needsLogin ? (
            <Link
              className="font-semibold underline underline-offset-2"
              href={`/login?returnTo=${encodeURIComponent(supplyDocketUrl(countryId, stateId))}`}
            >
              {t("signIn")}
            </Link>
          ) : (
            <button
              type="button"
              className="font-semibold underline underline-offset-2"
              onClick={reload}
            >
              {t("retry")}
            </button>
          )}
        </div>
      )}

      {!view && !error && (
        <div
          role="status"
          className="rounded-xl border border-card-border bg-card px-6 py-10 text-center text-body-sm text-muted shadow-card"
        >
          {t("loading")}
        </div>
      )}

      {view && (
        <SupplyForm
          key={JSON.stringify([
            view.docket.periodStart,
            view.docket.programs.length,
            view.sponsors.map((s) => `${s.chamber}:${s.label}:${s.adminOverride ?? false}`),
            view.omnibusAuthority?.activeDelegation?.delegateCharacterId ?? null,
          ])}
          view={view}
          countryId={countryId}
          stateId={stateId}
          legislatureHref={legislature}
          onDelegationChanged={reload}
        />
      )}
    </main>
  );
}

export function SupplyForm({
  view,
  countryId,
  stateId,
  legislatureHref,
  onDelegationChanged,
}: {
  view: SupplyDocketView;
  countryId: string;
  stateId?: string;
  legislatureHref?: string;
  onDelegationChanged?: () => void;
}) {
  const t = useTranslations("appropriations.docket");
  const { docket, sponsors, omnibusAuthority, omnibusFiscal, budgetProfile } = view;
  const isUsOmnibus =
    !stateId &&
    Boolean(docket.omnibus?.enabled) &&
    (Boolean(budgetProfile) ||
      usesUSAppropriations({ countryId: countryId.toUpperCase(), stateId }));
  const durationYears =
    budgetProfile?.durationYears ?? docket.omnibus?.durationYears ?? OMNIBUS_YEARS;

  const [draft, setDraft] = useState<OmnibusDraftState>(() => ({
    activeTab: "spending",
    periodStart:
      docket.status === "shutdown" ||
      docket.status === "transition" ||
      docket.status === "partial" ||
      sponsors.length === 0
        ? docket.periodStart
        : docket.nextPeriodStart,
    kind: isUsOmnibus ? "omnibus" : "annual",
    autoIncreaseEnabled: false,
    autoIncreaseMode: "economic",
    presetAnnualRate: "3",
    edits: {},
    sponsorIndex: 0,
    taxEdits: {},
    cancelledIds: [],
    startedPrograms: [],
    subsidyEdits: {},
    importedLabel: "",
  }));

  const [submitState, setSubmitState] = useState<SubmitState>({
    busy: false,
    error: "",
    risk: false,
    billId: "",
  });
  const submitting = useRef(false);

  const {
    activeTab,
    periodStart,
    kind,
    autoIncreaseEnabled,
    autoIncreaseMode,
    presetAnnualRate,
    edits,
    sponsorIndex,
    taxEdits,
    cancelledIds,
    startedPrograms,
    subsidyEdits,
    importedLabel,
  } = draft;
  const { busy, error, risk, billId } = submitState;

  const baseline =
    periodStart === docket.periodStart ? "currentPeriodPercent" : "nextPeriodPercent";
  const sponsor = sponsors[sponsorIndex];
  const canFile = Boolean(sponsor) && !billId;
  const canInteract = (kind === "annual" || kind === "omnibus") && !billId;
  const hasFiscalSuite = isUsOmnibus && kind === "omnibus" && Boolean(omnibusFiscal);

  const parsedPresetRate = Number(presetAnnualRate);
  const validPresetRate =
    presetAnnualRate.trim() !== "" &&
    Number.isInteger(parsedPresetRate) &&
    parsedPresetRate >= 1 &&
    parsedPresetRate <= MAX_ESCALATION_PERCENT;
  const escalation: SupplyEscalation = useMemo(
    () =>
      kind !== "omnibus" || !autoIncreaseEnabled
        ? { mode: "none" }
        : autoIncreaseMode === "economic"
          ? { mode: "economic" }
          : { mode: "preset", annualPercent: validPresetRate ? parsedPresetRate : 1 },
    [kind, autoIncreaseEnabled, autoIncreaseMode, validPresetRate, parsedPresetRate]
  );

  const billPrograms = docket.programs;
  const editablePrograms = useMemo(
    () => billPrograms.filter((program) => !program.protected),
    [billPrograms]
  );
  const cancelledSet = useMemo(() => new Set(cancelledIds), [cancelledIds]);

  const validRate = (value: string) =>
    value.trim() !== "" &&
    Number.isInteger(Number(value)) &&
    Number(value) >= 0 &&
    Number(value) <= MAX_SUPPLY_PERCENT;

  const lines = useMemo(
    () =>
      kind === "annual" || kind === "omnibus"
        ? editablePrograms.flatMap((p) => {
            if (cancelledSet.has(p.programId)) return [];
            const raw = edits[p.programId];
            const chosen = raw !== undefined ? (validRate(raw) ? Number(raw) : null) : p[baseline];
            if (chosen === null) return [];
            const shouldInclude =
              kind === "omnibus"
                ? chosen !== p[baseline] || chosen !== 100
                : chosen !== p[baseline];
            return shouldInclude ? [{ programId: p.programId, percent: chosen }] : [];
          })
        : [],
    [kind, editablePrograms, cancelledSet, edits, baseline]
  );

  const taxChanges = useMemo((): OmnibusTaxChange[] => {
    if (!hasFiscalSuite || !omnibusFiscal) return [];
    const changes: OmnibusTaxChange[] = [];
    for (const lever of omnibusFiscal.revenue.levers) {
      const edited = taxEdits[lever.taxType];
      if (edited !== undefined && Math.abs(edited - lever.currentRate) > 0.001) {
        changes.push({ taxType: lever.taxType, rate: edited });
      }
    }
    return changes;
  }, [hasFiscalSuite, omnibusFiscal, taxEdits]);

  const subsidyChanges = useMemo((): OmnibusSubsidyChange[] => {
    if (!hasFiscalSuite || !omnibusFiscal) return [];
    const options = [omnibusFiscal.subsidies.economyWide, ...omnibusFiscal.subsidies.sectors];
    const out: OmnibusSubsidyChange[] = [];
    for (const opt of options) {
      const key = subsidyKey(opt.scopeType, opt.targetSectorType);
      const edited = subsidyEdits[key];
      if (!edited) continue;
      const basePercent = opt.currentActive ? opt.currentPercent : 0;
      const pctChanged = edited.percent !== basePercent;
      const scopeChanged = edited.percent > 0 && edited.domesticOnly !== opt.currentDomesticOnly;
      if (pctChanged || scopeChanged) {
        out.push(edited);
      }
    }
    return out;
  }, [hasFiscalSuite, omnibusFiscal, subsidyEdits]);

  const plan: SupplyPlan = useMemo(
    () =>
      kind === "omnibus"
        ? {
            periodStart,
            kind: "omnibus",
            durationYears,
            escalation,
            lines,
            ...(taxChanges.length > 0 ? { taxChanges } : {}),
            ...(cancelledIds.length > 0 ? { cancelledPrograms: cancelledIds } : {}),
            ...(startedPrograms.length > 0 ? { startedPrograms } : {}),
            ...(subsidyChanges.length > 0 ? { subsidyChanges } : {}),
          }
        : { periodStart, kind, lines },
    [
      kind,
      periodStart,
      durationYears,
      escalation,
      lines,
      taxChanges,
      cancelledIds,
      startedPrograms,
      subsidyChanges,
    ]
  );

  const statement = useMemo(
    () =>
      projectSupplyStatement(docket.statement, plan, {
        economicEscalationRate: docket.omnibus?.economicFactors.combinedAnnualRate,
      }),
    [docket.statement, plan, docket.omnibus?.economicFactors.combinedAnnualRate]
  );

  const fiscalSummary = useMemo(() => {
    if (!hasFiscalSuite || !omnibusFiscal) return null;
    const previewSubsidies = Object.values(subsidyEdits);
    const previewPlan: SupplyPlan =
      previewSubsidies.length > 0 ? { ...plan, subsidyChanges: previewSubsidies } : plan;
    return buildOmnibusFiscalSummary({
      statement,
      plan: previewPlan,
      fiscalContext: omnibusFiscal,
    });
  }, [hasFiscalSuite, omnibusFiscal, statement, plan, subsidyEdits]);

  const startedLines = useMemo(
    () =>
      hasFiscalSuite && omnibusFiscal
        ? startedProgramStatementLines(omnibusFiscal.availablePrograms, startedPrograms)
        : [],
    [hasFiscalSuite, omnibusFiscal, startedPrograms]
  );

  const nationalImpacts = useMemo(
    () => summarizeNationalBonusImpacts([...statement.lines, ...startedLines]),
    [statement.lines, startedLines]
  );

  const activeQuickSet = useMemo(() => {
    const activeEditable = editablePrograms.filter((p) => !cancelledSet.has(p.programId));
    if (!activeEditable.length) return null;
    for (const preset of OMNIBUS_QUICK_SET_PERCENTS) {
      const allMatch = activeEditable.every((p) => {
        const raw = edits[p.programId];
        const current = raw !== undefined ? Number(raw) : p[baseline];
        return current === preset;
      });
      if (allMatch) return preset;
    }
    return null;
  }, [editablePrograms, cancelledSet, edits, baseline]);

  const adjustedCount = useMemo(
    () =>
      editablePrograms.filter((p) => {
        if (cancelledSet.has(p.programId)) return true;
        const raw = edits[p.programId];
        if (raw === undefined) return false;
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed !== p[baseline];
      }).length,
    [editablePrograms, cancelledSet, edits, baseline]
  );

  const spendingChangesCount = adjustedCount + startedPrograms.length + subsidyChanges.length;

  const billName = isUsOmnibus
    ? budgetProfile
      ? nationalOmnibusBillTitle(budgetProfile, kind, periodStart, statement.fiscalYear)
      : usOmnibusBillTitle(kind, periodStart, statement.fiscalYear)
    : t("billTitleFallback", {
        measure: kind === "annual" ? t("annualMeasure") : t("continuationMeasure"),
        turn: periodStart,
      });

  const programs = useMemo(
    () => new Map(billPrograms.map((program) => [program.programId, program])),
    [billPrograms]
  );

  const jurisdiction = stateId
    ? regionApiSubUrl(countryId, stateId, "legislature/bills")
    : `${legislatureApiUrl(countryId)}/bills`;
  const resolvedLegislatureHref =
    legislatureHref ??
    (stateId ? regionLegislatureUrl(countryId, stateId) : legislatureUrl(countryId));
  const billHref = billId
    ? stateId
      ? regionStateBillUrl(countryId, stateId, billId)
      : `/congress/bills/${billId}`
    : "";

  function dismissFeedback() {
    setSubmitState((prev) =>
      prev.error || prev.risk ? { ...prev, error: "", risk: false } : prev
    );
  }

  function applyQuickSetAll(percent: number) {
    dismissFeedback();
    setDraft((prev) => {
      const nextEdits = { ...prev.edits };
      const cancelled = new Set(prev.cancelledIds);
      for (const program of editablePrograms) {
        if (!cancelled.has(program.programId)) {
          nextEdits[program.programId] = String(percent);
        }
      }
      return { ...prev, edits: nextEdits };
    });
  }

  function resetAllSliders() {
    dismissFeedback();
    setDraft((prev) => ({
      ...prev,
      edits: {},
      cancelledIds: [],
      startedPrograms: [],
      subsidyEdits: {},
      importedLabel: "",
    }));
  }

  function applyGroupPercent(programIds: readonly string[], percent: number) {
    dismissFeedback();
    setDraft((prev) => {
      const nextEdits = { ...prev.edits };
      for (const id of programIds) {
        nextEdits[id] = String(percent);
      }
      return { ...prev, edits: nextEdits };
    });
  }

  function toggleCancelProgram(programId: string) {
    dismissFeedback();
    setDraft((prev) => {
      const exists = prev.cancelledIds.includes(programId);
      return {
        ...prev,
        cancelledIds: exists
          ? prev.cancelledIds.filter((id) => id !== programId)
          : [...prev.cancelledIds, programId],
      };
    });
  }

  function setTaxRate(taxType: OmnibusTaxType, rate: number) {
    dismissFeedback();
    setDraft((prev) => ({
      ...prev,
      taxEdits: { ...prev.taxEdits, [taxType]: rate },
    }));
  }

  function nudgeAllTaxes(deltaPp: number) {
    if (!omnibusFiscal) return;
    dismissFeedback();
    setDraft((prev) => {
      const nextTaxEdits = { ...prev.taxEdits };
      for (const lever of omnibusFiscal.revenue.levers) {
        if (!lever.affectsBudgetReceipts) continue;
        const current = nextTaxEdits[lever.taxType] ?? lever.currentRate;
        const raw = Math.max(lever.minRate, Math.min(lever.maxRate, current + deltaPp));
        const snapped = Math.round(raw / lever.step) * lever.step;
        nextTaxEdits[lever.taxType] = Number(snapped.toFixed(2));
      }
      return { ...prev, taxEdits: nextTaxEdits };
    });
  }

  function resetTaxes() {
    dismissFeedback();
    setDraft((prev) => ({ ...prev, taxEdits: {} }));
  }

  function addStartedProgram(start: OmnibusProgramStart) {
    dismissFeedback();
    setDraft((prev) =>
      prev.startedPrograms.some((p) => p.programId === start.programId)
        ? prev
        : { ...prev, startedPrograms: [...prev.startedPrograms, start] }
    );
  }

  function updateStartedProgram(
    programId: string,
    patch: Partial<Pick<OmnibusProgramStart, "level" | "percent">>
  ) {
    dismissFeedback();
    setDraft((prev) => ({
      ...prev,
      startedPrograms: prev.startedPrograms.map((p) =>
        p.programId === programId ? { ...p, ...patch } : p
      ),
    }));
  }

  function removeStartedProgram(programId: string) {
    dismissFeedback();
    setDraft((prev) => ({
      ...prev,
      startedPrograms: prev.startedPrograms.filter((p) => p.programId !== programId),
    }));
  }

  function setSubsidyChange(change: OmnibusSubsidyChange) {
    dismissFeedback();
    const key = subsidyKey(change.scopeType, change.targetSectorType);
    setDraft((prev) => ({
      ...prev,
      subsidyEdits: { ...prev.subsidyEdits, [key]: change },
    }));
  }

  function resetSubsidies() {
    dismissFeedback();
    setDraft((prev) => ({ ...prev, subsidyEdits: {} }));
  }

  function importPreviousOmnibus() {
    const previous = omnibusFiscal?.previousOmnibus;
    if (!previous) return;
    dismissFeedback();
    const editableIdSet = new Set(editablePrograms.map((p) => p.programId));
    const availableIdSet = new Set(
      (omnibusFiscal?.availablePrograms ?? []).map((p) => p.programId)
    );
    const nextEdits: Record<string, string> = {};
    for (const line of previous.plan.lines) {
      if (editableIdSet.has(line.programId)) {
        nextEdits[line.programId] = String(line.percent);
      }
    }
    const nextTaxEdits: Partial<Record<OmnibusTaxType, number>> = {};
    for (const change of previous.plan.taxChanges ?? []) {
      nextTaxEdits[change.taxType] = change.rate;
    }
    const nextCancelled = (previous.plan.cancelledPrograms ?? []).filter((id) =>
      editableIdSet.has(id)
    );
    const nextStarted = (previous.plan.startedPrograms ?? []).filter((s) =>
      availableIdSet.has(s.programId)
    );
    const nextSubsidies: Record<string, OmnibusSubsidyChange> = {};
    for (const sub of previous.plan.subsidyChanges ?? []) {
      nextSubsidies[subsidyKey(sub.scopeType, sub.targetSectorType)] = sub;
    }
    const esc = previous.plan.escalation;
    setDraft((prev) => ({
      ...prev,
      edits: nextEdits,
      taxEdits: nextTaxEdits,
      cancelledIds: nextCancelled,
      startedPrograms: nextStarted,
      subsidyEdits: nextSubsidies,
      autoIncreaseEnabled: Boolean(esc && esc.mode !== "none"),
      autoIncreaseMode: esc?.mode === "preset" ? "preset" : "economic",
      presetAnnualRate: esc?.mode === "preset" ? String(esc.annualPercent) : prev.presetAnnualRate,
      importedLabel: previous.title,
    }));
  }

  function rateControl(programId: string | null) {
    const program = programId === null ? undefined : programs.get(programId);
    if (!canInteract || !program || program.protected) return null;
    const rawValue = edits[program.programId] ?? String(program[baseline]);
    const numericValue = validRate(rawValue) ? Number(rawValue) : program[baseline];
    const effectStrength = appropriationEffectStrength(numericValue / 100);
    return (
      <div className="flex min-w-[13.5rem] items-center gap-2">
        <div className="min-w-0 flex-1">
          <Slider
            aria-label={t("fundingSliderAria", { title: program.title })}
            min={0}
            max={MAX_SUPPLY_PERCENT}
            step={1}
            disabled={busy}
            variant={sliderVariantForPercent(numericValue)}
            value={numericValue}
            onChange={(event) => {
              dismissFeedback();
              setDraft((previous) => ({
                ...previous,
                edits: { ...previous.edits, [program.programId]: event.target.value },
              }));
            }}
          />
        </div>
        <label className="inline-flex shrink-0 items-center gap-0.5 text-body-sm text-muted">
          <input
            className={`${inputClass} w-14 text-right`}
            aria-label={t("proposedRateAria", { title: program.title })}
            type="number"
            min={0}
            max={MAX_SUPPLY_PERCENT}
            step={1}
            required
            disabled={busy}
            value={rawValue}
            onChange={(event) => {
              const value = event.target.value;
              dismissFeedback();
              setDraft((previous) => ({
                ...previous,
                edits: { ...previous.edits, [program.programId]: value },
              }));
            }}
          />
          <span>%</span>
        </label>
        <div className="w-16 shrink-0 text-right">
          <EffectStrengthMeter
            fundingPercent={numericValue}
            effectStrength={effectStrength}
            compact
          />
        </div>
      </div>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sponsor || submitting.current || billId) return;
    if (kind === "annual" || kind === "omnibus") {
      const invalid = editablePrograms.find((program) => {
        if (cancelledSet.has(program.programId)) return false;
        const input = edits[program.programId];
        return input !== undefined && !validRate(input);
      });
      if (invalid) {
        setSubmitState((prev) => ({
          ...prev,
          error: t("invalidProgramRate", { max: MAX_SUPPLY_PERCENT, title: invalid.title }),
        }));
        return;
      }
    }
    if (
      kind === "omnibus" &&
      autoIncreaseEnabled &&
      autoIncreaseMode === "preset" &&
      !validPresetRate
    ) {
      setSubmitState((prev) => ({
        ...prev,
        error: t("invalidEscalationRate", { max: MAX_ESCALATION_PERCENT }),
      }));
      return;
    }

    submitting.current = true;
    setSubmitState((prev) => ({ ...prev, busy: true, error: "" }));
    try {
      const response = await fetch(jurisdiction, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: billName,
          summary:
            isUsOmnibus && budgetProfile
              ? nationalOmnibusBillSummary(budgetProfile, kind, periodStart)
              : kind === "omnibus"
                ? t("omnibusSummaryFallback", { turn: periodStart })
                : kind === "annual"
                  ? t("annualSummaryFallback", { turn: periodStart })
                  : t("continuationSummaryFallback", { turn: periodStart }),
          chamber: sponsor.chamber,
          category: "appropriations",
          provisions: [],
          supplyPlan: plan,
          ...(sponsor.viaParty ? { proposeViaPartyNpp: true } : {}),
          ...(sponsor.usesStateStrength ? { expectStatePartyStrength: true } : {}),
          ...(risk ? { confirmElectionRisk: true } : {}),
        }),
      });
      const body = await response.json();
      if (!response.ok) {
        setSubmitState((prev) => ({
          ...prev,
          risk: body?.requiresElectionRiskConfirmation ? true : prev.risk,
          error: apiErrorText(body, t("fileBillError")),
        }));
        return;
      }
      setSubmitState({
        busy: false,
        error: "",
        risk: false,
        billId: String(body.billId ?? ""),
      });
    } catch {
      setSubmitState((prev) => ({
        ...prev,
        error: t("fileBillNetworkError"),
      }));
    } finally {
      submitting.current = false;
      setSubmitState((prev) => ({ ...prev, busy: false }));
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <AppropriationsMasthead
        countryId={countryId}
        stateId={stateId}
        scopeName={view.scopeName}
        legislatureHref={resolvedLegislatureHref}
        isUsOmnibus={isUsOmnibus}
        view={view}
        statement={statement}
        fiscalSummary={fiscalSummary}
        adjustedCount={adjustedCount}
        adjustableTotal={editablePrograms.length}
        canFile={canFile}
        isAdminOverride={Boolean(sponsor?.adminOverride)}
        showSpendingMixBar={!hasFiscalSuite || activeTab === "spending"}
      />

      {isUsOmnibus &&
        view.supplyExpiration &&
        (view.supplyExpiration.carryForwardOnLapse ||
          view.supplyExpiration.expired ||
          view.supplyExpiration.activeOmnibusBillId ||
          (view.supplyExpiration.turnsRemaining !== null &&
            view.supplyExpiration.turnsRemaining <= 24)) && (
          <SupplyExpirationBanner expiration={view.supplyExpiration} showDocketLink={false} />
        )}

      {isUsOmnibus &&
        omnibusAuthority &&
        (omnibusAuthority.isExecutive ||
          omnibusAuthority.isPresident ||
          omnibusAuthority.isDelegate) && (
          <PresidentialDelegationCard
            countryId={countryId}
            authority={omnibusAuthority}
            budgetProfile={budgetProfile}
            scopeName={view.scopeName}
            onUpdated={onDelegationChanged}
          />
        )}

      {editablePrograms.length === 0 && (
        <p className="rounded-lg border border-card-border bg-card p-4 text-body-sm text-muted">
          {t("standingOnly")}
        </p>
      )}

      <OmnibusControlsRibbon
        isUsOmnibus={isUsOmnibus}
        budgetProfile={budgetProfile}
        status={docket.status}
        activeTab={hasFiscalSuite ? activeTab : "spending"}
        onTabChange={(nextTab) => setDraft((prev) => ({ ...prev, activeTab: nextTab }))}
        hasRevenueTab={hasFiscalSuite}
        spendingChangesCount={spendingChangesCount}
        revenueChangesCount={taxChanges.length}
        previousOmnibus={omnibusFiscal?.previousOmnibus ?? null}
        onImportPrevious={importPreviousOmnibus}
        importedLabel={importedLabel}
        onNudgeAllTaxes={nudgeAllTaxes}
        onResetTaxes={resetTaxes}
        periodStart={periodStart}
        currentPeriodStart={docket.periodStart}
        nextPeriodStart={docket.nextPeriodStart}
        onPeriodStartChange={(next) => {
          dismissFeedback();
          setDraft((prev) => ({ ...prev, periodStart: next, edits: {} }));
        }}
        kind={kind}
        onKindChange={(next) => {
          dismissFeedback();
          setDraft((prev) => ({
            ...prev,
            kind: next,
            activeTab: next === "omnibus" ? prev.activeTab : "spending",
          }));
        }}
        sponsors={sponsors}
        sponsorIndex={sponsorIndex}
        onSponsorIndexChange={(idx) => {
          dismissFeedback();
          setDraft((prev) => ({ ...prev, sponsorIndex: idx }));
        }}
        canInteract={canInteract}
        canFile={canFile}
        busy={busy}
        billId={billId}
        billName={billName}
        billHref={billHref}
        risk={risk}
        error={error}
        activeQuickSet={activeQuickSet}
        onQuickSetAll={applyQuickSetAll}
        onResetAll={resetAllSliders}
        autoIncreaseEnabled={autoIncreaseEnabled}
        onAutoIncreaseToggle={(enabled) => {
          dismissFeedback();
          setDraft((prev) => ({ ...prev, autoIncreaseEnabled: enabled }));
        }}
        autoIncreaseMode={autoIncreaseMode}
        onAutoIncreaseModeChange={(mode) => {
          dismissFeedback();
          setDraft((prev) => ({ ...prev, autoIncreaseMode: mode }));
        }}
        presetAnnualRate={presetAnnualRate}
        onPresetAnnualRateChange={(val) => {
          dismissFeedback();
          setDraft((prev) => ({ ...prev, presetAnnualRate: val }));
        }}
        economicCombinedRate={docket.omnibus?.economicFactors.combinedAnnualRate ?? 0}
        economicGdpGrowth={docket.omnibus?.economicFactors.gdpGrowth ?? 0}
        economicInflationRate={docket.omnibus?.economicFactors.inflationRate ?? 0}
      />

      {hasFiscalSuite && activeTab === "revenue" && omnibusFiscal && fiscalSummary ? (
        <OmnibusRevenuePanel
          revenueContext={omnibusFiscal.revenue}
          fiscalSummary={fiscalSummary}
          budgetProfile={budgetProfile}
          canInteract={canInteract}
          busy={busy}
          onSetTaxRate={setTaxRate}
          onResetTaxes={resetTaxes}
        />
      ) : (
        <>
          {nationalImpacts.length > 0 && <NationalMetricImpactPanel impacts={nationalImpacts} />}

          <SupplyStatementTable
            statement={statement}
            plan={plan}
            shortMeasureNoun={budgetProfile?.cosmetic.shortMeasureNoun}
            cancelledIds={cancelledSet}
            onToggleCancelProgram={
              canInteract && kind === "omnibus" ? toggleCancelProgram : undefined
            }
            defaultCollapsedDomains={isUsOmnibus}
            onSetGroupPercent={canInteract ? applyGroupPercent : undefined}
            rateControl={(line) => rateControl(line.programId)}
          />

          {hasFiscalSuite && omnibusFiscal && fiscalSummary && (
            <>
              <OmnibusProgramStarter
                availablePrograms={omnibusFiscal.availablePrograms}
                startedPrograms={startedPrograms}
                currencyCode={statement.currencyCode}
                referenceTotal={statement.baselineTotal}
                scopeAdjective={budgetProfile?.cosmetic.scopeAdjective}
                shortMeasureNoun={budgetProfile?.cosmetic.shortMeasureNoun}
                canInteract={canInteract}
                busy={busy}
                onAddProgram={addStartedProgram}
                onUpdateProgram={updateStartedProgram}
                onRemoveProgram={removeStartedProgram}
              />

              <OmnibusSubsidyPanel
                subsidies={fiscalSummary.subsidies}
                currencyCode={statement.currencyCode}
                referenceTotal={statement.baselineTotal}
                canInteract={canInteract}
                busy={busy}
                hasChanges={subsidyChanges.length > 0}
                onSetSubsidy={setSubsidyChange}
                onResetSubsidies={resetSubsidies}
              />
            </>
          )}
        </>
      )}
    </form>
  );
}
