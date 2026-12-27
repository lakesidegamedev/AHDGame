"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Slider } from "@/components/ui/Slider";
import { MAX_SUPPLY_PERCENT, type SupplyPlan } from "@/lib/appropriations/rules";
import {
  scaleLineBonuses,
  summarizeNationalBonusImpacts,
} from "@/lib/appropriations/rules/bonuses";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import { numberToTitleWord } from "@/lib/appropriations/rules/countryBudgetProfile";
import { projectSupplyStatement, type SupplyStatement } from "@/lib/appropriations/rules/statement";
import { statementForUSAppropriation, US_APPROPRIATIONS } from "@/lib/countries/us/appropriations";
import { formatPercent } from "@/lib/ui/numbers";
import {
  BonusImpactPills,
  EffectStrengthMeter,
  formatBonusMagnitude,
  shortMetricLabel,
} from "./BonusImpactPills";
import {
  usesCompactBudgetScale,
} from "./supplyMoneyFormat";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

type StatementLine = SupplyStatement["lines"][number];
type ScopeFilter = "all" | "editable" | "fixed" | "changed" | "cancelled";

const field =
  "rounded-lg border border-card-border bg-background px-2.5 py-1 text-body-sm text-foreground focus:border-primary focus:outline-none";

function sliderVariantForPercent(percent: number): "error" | "warning" | "primary" | "success" {
  if (percent < 50) return "error";
  if (percent < 100) return "warning";
  if (percent > 100) return "success";
  return "primary";
}

function subtotal(lines: StatementLine[], key: "currentAnnual" | "proposedAnnual"): number | null {
  const amounts = lines.flatMap((line) => {
    const value = line[key];
    return value === null ? [] : [value];
  });
  return amounts.length ? amounts.reduce((sum, amount) => sum + amount, 0) : null;
}

interface StatementGroup {
  key: string;
  name: string;
  lines: StatementLine[];
  current: number | null;
  proposed: number | null;
  editableIds: string[];
  allFixed: boolean;
}

function spendingGroups(
  statement: SupplyStatement,
  currentOnly: boolean,
  standingGroupLabel: string,
  mandatoryGroupLabel: string
): StatementGroup[] {
  if (currentOnly) {
    const scopes = [...US_APPROPRIATIONS, { id: null, shortTitle: standingGroupLabel }];
    return scopes.map(({ id, shortTitle: name }) => {
      const slice = statementForUSAppropriation(statement, id);
      const editableIds = slice.lines
        .filter((l) => l.editable && l.programId)
        .map((l) => l.programId!);
      return {
        key: `us:${id ?? "standing"}`,
        name,
        lines: slice.lines,
        current: slice.currentTotal,
        proposed: slice.proposedTotal,
        editableIds,
        allFixed: editableIds.length === 0,
      };
    });
  }

  const buckets = new Map<string, StatementLine[]>();
  for (const line of statement.lines) {
    // Group domain-tagged programs by Policy Domain; fold debt interest & grants cleanly into Fixed Obligations when domains exist.
    const hasDomains = statement.lines.some((l) => Boolean(l.domain));
    const bucket = line.domain
      ? line.domain
      : hasDomains && line.fixed
        ? mandatoryGroupLabel
        : line.category;
    const existing = buckets.get(bucket);
    if (existing) existing.push(line);
    else buckets.set(bucket, [line]);
  }

  return Array.from(buckets.entries())
    .map(([name, lines]): StatementGroup => {
      // Sort adjustable lines by size desc, then fixed lines by size desc.
      const sortedLines = [...lines].sort((a, b) => {
        if (a.fixed !== b.fixed) return a.fixed ? 1 : -1;
        return (b.proposedAnnual ?? -1) - (a.proposedAnnual ?? -1);
      });
      const editableIds = sortedLines
        .filter((l) => l.editable && l.programId)
        .map((l) => l.programId!);
      return {
        key: name,
        name,
        lines: sortedLines,
        current: subtotal(sortedLines, "currentAnnual"),
        proposed: subtotal(sortedLines, "proposedAnnual"),
        editableIds,
        allFixed: editableIds.length === 0,
      };
    })
    .sort((a, b) => {
      if (a.allFixed !== b.allFixed) return a.allFixed ? 1 : -1;
      return (b.proposed ?? 0) - (a.proposed ?? 0);
    });
}

export function SupplyStatementTable({
  statement,
  plan,
  shortMeasureNoun = "omnibus",
  rateControl,
  cancelledIds,
  onToggleCancelProgram,
  onSetGroupPercent,
  defaultCollapsedDomains = false,
  currentOnly = false,
}: {
  statement: SupplyStatement;
  plan: SupplyPlan;
  shortMeasureNoun?: string;
  rateControl?: (line: StatementLine) => ReactNode;
  cancelledIds?: ReadonlySet<string>;
  onToggleCancelProgram?: (programId: string) => void;
  onSetGroupPercent?: (programIds: readonly string[], percent: number) => void;
  defaultCollapsedDomains?: boolean;
  currentOnly?: boolean;
}) {
  const t = useTranslations("appropriations.statement");
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [toggledGroups, setToggledGroups] = useState<Record<string, boolean>>({});
  const [forceExpandAll, setForceExpandAll] = useState<boolean | null>(null);

  const compactScale = usesCompactBudgetScale(statement.baselineTotal);
  const budgetFmt = useBudgetCurrencyFormat(statement.currencyCode);
  const amount = (value: number | null | undefined) =>
    budgetFmt.formatCompact(value, { compactScale });
  const signed = (value: number | null | undefined) =>
    budgetFmt.formatCompact(value, { compactScale, signed: true });
  const exact = (value: number | null | undefined) => budgetFmt.formatFull(value);

  const annualChange =
    statement.currentTotal === null || statement.proposedTotal === null
      ? null
      : statement.proposedTotal - statement.currentTotal;

  const cancelledSet = cancelledIds ?? new Set(plan.cancelledPrograms ?? []);
  const changedIds = new Set([...plan.lines.map((line) => line.programId), ...cancelledSet]);
  const neutral = projectSupplyStatement(statement, {
    periodStart: plan.periodStart,
    kind: plan.kind,
    ...(plan.durationYears !== undefined ? { durationYears: plan.durationYears } : {}),
    lines: [],
  });
  const renewalAmounts = new Map(neutral.lines.map((line) => [line.id, line.proposedAnnual]));
  const rateChangeEffects = new Map<string, number | null>();
  for (const line of statement.lines) {
    if (line.programId === null || !changedIds.has(line.programId)) continue;
    const renewed = renewalAmounts.get(line.id);
    rateChangeEffects.set(
      line.id,
      renewed == null || line.proposedAnnual === null ? null : line.proposedAnnual - renewed
    );
  }
  const effects = Array.from(rateChangeEffects.values());
  const rateChangeTotal = effects.reduce<number | null>(
    (sum, value) => (sum === null || value === null ? null : sum + value),
    0
  );

  const editableCount = statement.lines.filter((line) => line.editable).length;
  const fixedCount = statement.lines.length - editableCount;
  const changedCount = statement.lines.filter(
    (line) => line.programId !== null && changedIds.has(line.programId)
  ).length;
  const cancelledCount = statement.lines.filter(
    (line) => line.programId !== null && cancelledSet.has(line.programId)
  ).length;

  const term = query.trim().toLowerCase();
  const changedOnly = scopeFilter === "changed";
  const allGroups = spendingGroups(statement, currentOnly, t("standingGroup"), t("mandatoryGroup"));
  const useAccordion =
    defaultCollapsedDomains && allGroups.length > 2 && statement.lines.length > 12;

  const groups = allGroups
    .map((group) => ({
      ...group,
      visible: group.lines.filter((line) => {
        if (scopeFilter === "editable" && !line.editable) return false;
        if (scopeFilter === "fixed" && line.editable) return false;
        if (changedOnly && (line.programId === null || !changedIds.has(line.programId)))
          return false;
        if (
          scopeFilter === "cancelled" &&
          (line.programId === null || !cancelledSet.has(line.programId))
        )
          return false;
        if (!term) return true;
        const bonusText = (line.bonuses ?? []).map((b) => b.metricLabel).join(" ");
        return [
          group.name,
          line.title,
          line.category,
          line.domain ?? "",
          line.enactedLevelName ?? "",
          line.kind,
          t(`kind.${line.kind}`),
          bonusText,
        ].some((text) => text.toLowerCase().includes(term));
      }),
    }))
    .filter((group) => group.visible.length > 0 || (currentOnly && !term && !group.lines.length));

  const visibleCount = groups.reduce((sum, group) => sum + group.visible.length, 0);
  const continuation = plan.kind === "continuation";
  const isOmnibus = plan.kind === "omnibus";
  const schedule = !currentOnly && isOmnibus ? statement.multiYearSchedule : null;
  const durationYears =
    schedule?.durationYears ?? schedule?.years.length ?? plan.durationYears ?? 4;
  const durationWord = numberToTitleWord(durationYears);
  const scheduleGridCols =
    (schedule?.years.length ?? 4) + 1 <= 4
      ? "sm:grid-cols-4"
      : (schedule?.years.length ?? 4) + 1 === 5
        ? "sm:grid-cols-5"
        : (schedule?.years.length ?? 4) + 1 === 6
          ? "sm:grid-cols-3 lg:grid-cols-6"
          : "sm:grid-cols-4";
  const hasEscalation = Boolean(schedule && schedule.escalation.mode !== "none");

  const totals: { key: string; label: string; value: number | null; isChange?: boolean }[] = [
    {
      key: "baseline",
      label: plan.packageId ? t("billBaseline") : t("budgetBaseline"),
      value: statement.baselineTotal,
    },
    {
      key: "inForce",
      label: currentOnly ? t("inForce") : t("inForceBeforeBill"),
      value: statement.currentTotal,
    },
  ];
  if (!currentOnly) {
    totals.push(
      {
        key: "proposed",
        label: statement.unpricedChanges
          ? isOmnibus
            ? t("proposedY1Known")
            : t("proposedKnown")
          : isOmnibus
            ? t("proposedY1")
            : t("proposed"),
        value: statement.proposedTotal,
      },
      {
        key: "change",
        label: statement.unpricedChanges ? t("changeKnown") : t("changeFromInForce"),
        value: annualChange,
        isChange: true,
      }
    );
  }

  function isGroupOpen(groupKey: string): boolean {
    if (term.length > 0) return true;
    if (toggledGroups[groupKey] !== undefined) return toggledGroups[groupKey];
    if (forceExpandAll !== null) return forceExpandAll;
    return !useAccordion;
  }

  function toggleGroup(groupKey: string) {
    const currentlyOpen = isGroupOpen(groupKey);
    setToggledGroups((prev) => ({ ...prev, [groupKey]: !currentlyOpen }));
  }

  function setAllOpen(open: boolean) {
    setForceExpandAll(open);
    setToggledGroups({});
  }

  const hasActiveFilters = Boolean(query || scopeFilter !== "all");
  const anyCollapsed = groups.some((g) => !isGroupOpen(g.key));

  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      {/* Compact Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-card-border px-5 py-3">
        <div className="flex items-center gap-2">
          <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-primary" />
          <h2 className="text-body font-semibold text-foreground">
            {currentOnly
              ? t("titleCurrentOnly")
              : isOmnibus
                ? t("titleOmnibus")
                : plan.packageId
                  ? t("titlePackage")
                  : t("titleDefault")}
          </h2>
        </div>
        <p className="text-body-sm text-muted">
          {t("metaLine", {
            fyPrefix:
              statement.fiscalYear !== null
                ? isOmnibus
                  ? t("fyRange", {
                      start: statement.fiscalYear,
                      end: statement.fiscalYear + durationYears - 1,
                    })
                  : t("fySingle", { year: statement.fiscalYear })
                : "",
            turn: plan.periodStart,
            basis: plan.packageId ? t("billAuthority") : t(`basis.${statement.basis}`),
            currency: budgetFmt.isConverted ? budgetFmt.displayCode : statement.currencyCode,
          })}
        </p>
      </div>

      {/* Slim 1-row reconciliation strip */}
      <dl className="grid grid-cols-2 gap-px border-b border-card-border bg-card-border sm:grid-cols-5">
        {totals.map(({ key, label, value, isChange }) => {
          const changeTone =
            !isChange || value === null || Math.abs(value) < 0.005
              ? "text-foreground"
              : value > 0
                ? "text-warning"
                : "text-success";
          return (
            <div key={key} className="min-w-0 bg-card px-3.5 py-2" title={exact(value)}>
              <dt className="truncate text-body-sm font-medium text-muted">{label}</dt>
              <dd className={`mt-0.5 font-mono text-body font-bold tabular-nums ${changeTone}`}>
                {isChange ? signed(value) : amount(value)}
              </dd>
            </div>
          );
        })}
        {!currentOnly && (
          <div className="min-w-0 bg-card-elevated/40 px-3.5 py-2" title={exact(rateChangeTotal)}>
            <dt className="truncate text-body-sm font-medium text-muted">
              {t("changeFromRenewal")}
            </dt>
            <dd
              className={`mt-0.5 font-mono text-body font-bold tabular-nums ${
                rateChangeTotal === null || Math.abs(rateChangeTotal) < 0.005
                  ? "text-foreground"
                  : rateChangeTotal > 0
                    ? "text-warning"
                    : "text-success"
              }`}
            >
              {signed(rateChangeTotal)}
            </dd>
          </div>
        )}
      </dl>

      {/* Compact 1-row multi-year projection */}
      {schedule && (
        <div
          className="border-b border-card-border bg-card-elevated/25 px-5 py-2.5"
          aria-label={t("projectionAria", { durationWord })}
        >
          <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-body-sm">
            <h3 className="font-semibold text-foreground">
              {t("projectionHeading", { durationWord, noun: shortMeasureNoun })}
            </h3>
            <span className="text-muted">
              {schedule.escalation.mode === "none"
                ? t("projectionFlat", { years: durationYears })
                : schedule.escalation.mode === "economic"
                  ? t("projectionEconomic", {
                      rate: formatPercent(schedule.economicRateUsed ?? 0, 1),
                    })
                  : t("projectionPreset", { percent: schedule.escalation.annualPercent })}
            </span>
          </div>
          <dl
            className={`grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-card-border bg-card-border ${scheduleGridCols}`}
          >
            {schedule.years.map((entry) => (
              <div
                key={entry.yearIndex}
                className="min-w-0 bg-card px-3 py-1.5"
                title={exact(entry.annualTotal)}
              >
                <dt className="text-body-sm text-muted">
                  Y{entry.yearNumber}
                  {entry.fiscalYear !== null ? ` (FY ${entry.fiscalYear})` : ""}
                </dt>
                <dd className="font-mono text-body-sm font-bold tabular-nums text-foreground">
                  {amount(entry.annualTotal)}
                </dd>
                {entry.yearIndex > 0 &&
                  entry.deltaFromYearOne !== null &&
                  Math.abs(entry.deltaFromYearOne) >= 1 && (
                    <dd className="font-mono text-body-sm text-muted tabular-nums">
                      {signed(entry.deltaFromYearOne)}
                    </dd>
                  )}
              </div>
            ))}
            <div className="min-w-0 bg-card px-3 py-1.5" title={exact(schedule.fourYearTotal)}>
              <dt className="text-body-sm font-semibold text-muted">
                {t("multiYearTotal", { durationWord })}
              </dt>
              <dd className="font-mono text-body-sm font-bold tabular-nums text-gold">
                {amount(schedule.fourYearTotal)}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {(continuation || !statement.complete || statement.unpricedChanges) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-card-border px-5 py-2 text-body-sm text-muted">
          {continuation && <span>{t("continuationBanner")}</span>}
          {!statement.complete && (
            <span className="font-medium text-warning">{t("incompleteBanner")}</span>
          )}
          {statement.unpricedChanges && (
            <span className="font-medium text-warning">{t("unpricedBanner")}</span>
          )}
        </div>
      )}

      {/* Compact Search & Filter Bar */}
      <div className="flex flex-wrap items-end justify-between gap-2.5 border-b border-card-border bg-card-elevated/30 px-5 pt-2">
        <div className="flex flex-wrap items-end gap-3">
          {!currentOnly && (
            <div
              className="flex gap-0.5 overflow-x-auto"
              role="group"
              aria-label={t("filterLinesAria")}
            >
              <button
                type="button"
                aria-pressed={scopeFilter === "all"}
                className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                  scopeFilter === "all"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
                onClick={() => setScopeFilter("all")}
              >
                {t("filterAll", { count: statement.lines.length })}
              </button>
              <button
                type="button"
                aria-pressed={scopeFilter === "editable"}
                className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                  scopeFilter === "editable"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
                onClick={() => setScopeFilter("editable")}
              >
                {t("filterAdjustable", { count: editableCount })}
              </button>
              {fixedCount > 0 && (
                <button
                  type="button"
                  aria-pressed={scopeFilter === "fixed"}
                  className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                    scopeFilter === "fixed"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                  onClick={() => setScopeFilter("fixed")}
                >
                  {t("filterFixed", { count: fixedCount })}
                </button>
              )}
              {changedCount > 0 && (
                <button
                  type="button"
                  aria-pressed={scopeFilter === "changed"}
                  className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                    scopeFilter === "changed"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                  onClick={() => setScopeFilter("changed")}
                >
                  {t("filterChanged", { count: changedCount })}
                </button>
              )}
              {cancelledCount > 0 && (
                <button
                  type="button"
                  aria-pressed={scopeFilter === "cancelled"}
                  className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                    scopeFilter === "cancelled"
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                  }`}
                  onClick={() => setScopeFilter("cancelled")}
                >
                  {t("filterCancelled", { count: cancelledCount })}
                </button>
              )}
            </div>
          )}

          <label className="mb-1.5 inline-flex items-center">
            <span className="sr-only">{t("searchAria")}</span>
            <input
              type="search"
              aria-label={t("searchAria")}
              placeholder={t("searchPlaceholder")}
              className={`${field} w-52 sm:w-64`}
              value={query}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>

          {!currentOnly && (
            <select
              aria-label={t("showLinesAria")}
              className={field}
              value={changedOnly ? "changed" : "all"}
              onChange={(event) =>
                setScopeFilter(
                  event.target.value === "changed" || event.target.value === "amended"
                    ? "changed"
                    : "all"
                )
              }
            >
              <option value="all">{t("allFundingLines")}</option>
              <option value="changed">{t("changedRatesOnly")}</option>
            </select>
          )}

          {hasActiveFilters && (
            <button
              type="button"
              className="text-body-sm font-medium text-primary hover:underline"
              onClick={() => {
                setQuery("");
                setScopeFilter("all");
              }}
            >
              {t("showAllLines")}
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-body-sm text-muted">
          <span className="tabular-nums">
            {t("showingCount", { visible: visibleCount, total: statement.lines.length })}
          </span>
          {allGroups.length > 1 && (
            <button
              type="button"
              onClick={() => setAllOpen(anyCollapsed)}
              className="rounded border border-card-border bg-card px-2 py-0.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
            >
              {anyCollapsed ? t("expandAll") : t("collapseAll")}
            </button>
          )}
        </div>
      </div>

      {/* Domain Accordion & Rows */}
      <div className="divide-y divide-card-border">
        {groups.length === 0 ? (
          <div className="px-5 py-8 text-center text-body-sm text-muted">{t("emptyFilter")}</div>
        ) : (
          groups.map((group) => {
            const open = isGroupOpen(group.key);
            const editableVisible = group.visible.filter(
              (l) => l.editable && l.programId && !cancelledSet.has(l.programId)
            );
            const domainCancelledCount = group.visible.filter(
              (l) => l.programId && cancelledSet.has(l.programId)
            ).length;
            const percents = editableVisible.map(
              (l) => l.proposedPercent ?? l.currentPercent ?? 100
            );
            const uniformPercent =
              percents.length > 0 && percents.every((p) => p === percents[0]) ? percents[0] : null;
            const avgPercent =
              percents.length > 0
                ? Math.round(percents.reduce((s, p) => s + p, 0) / percents.length)
                : 100;
            const domainDelta =
              group.current !== null && group.proposed !== null
                ? group.proposed - group.current
                : null;
            const domainImpacts = summarizeNationalBonusImpacts(group.visible).slice(0, 3);
            const canSlideGroup =
              !currentOnly && Boolean(onSetGroupPercent) && editableVisible.length > 0;

            return (
              <div key={group.key}>
                {/* Domain Summary Row (with Domain-Level Slider!) */}
                <div className="flex flex-wrap items-center justify-between gap-3 bg-card-elevated/25 px-5 py-2.5 transition-colors hover:bg-card-elevated/45">
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <svg
                      aria-hidden
                      className={`h-4 w-4 shrink-0 text-muted transition-transform ${
                        open ? "" : "-rotate-90"
                      }`}
                      viewBox="0 0 20 20"
                      fill="currentColor"
                    >
                      <path
                        fillRule="evenodd"
                        d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                        clipRule="evenodd"
                      />
                    </svg>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-body-lg font-semibold text-foreground">
                          {group.name}
                        </h3>
                        <span className="rounded-full bg-card-muted px-2 py-0.5 font-mono text-body-sm text-muted tabular-nums">
                          {group.visible.length}
                        </span>
                        {group.allFixed && (
                          <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted">
                            {t("fixedBadge")}
                          </span>
                        )}
                        {domainCancelledCount > 0 && (
                          <span className="rounded-full border border-error/40 bg-error/10 px-2 py-0.5 font-mono text-body-sm font-semibold text-error tabular-nums">
                            {t("cancelledCount", { count: domainCancelledCount })}
                          </span>
                        )}
                      </div>
                      {!open && domainImpacts.length > 0 && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {domainImpacts.map((imp) => (
                            <span
                              key={imp.metricId}
                              className={`font-mono text-body-sm font-semibold tabular-nums ${
                                imp.sentiment === "positive" ? "text-success" : "text-error"
                              }`}
                            >
                              {shortMetricLabel(imp.metricId, imp.metricLabel)}{" "}
                              {formatBonusMagnitude(imp.totalDeltaFromCurrent, imp.unit, true)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </button>

                  {/* Domain-Level Slider */}
                  {canSlideGroup && (
                    <div className="flex w-52 shrink-0 items-center gap-2.5 sm:w-60">
                      <div className="min-w-0 flex-1">
                        <Slider
                          aria-label={t("groupSliderAria", { name: group.name })}
                          min={0}
                          max={MAX_SUPPLY_PERCENT}
                          step={5}
                          variant={sliderVariantForPercent(avgPercent)}
                          value={avgPercent}
                          onChange={(event) => {
                            const pct = Number(event.target.value);
                            onSetGroupPercent?.(
                              editableVisible.map((l) => l.programId!),
                              pct
                            );
                          }}
                        />
                      </div>
                      <span className="w-12 shrink-0 text-right font-mono text-body-sm font-semibold tabular-nums text-foreground">
                        {uniformPercent !== null ? `${uniformPercent}%` : `~${avgPercent}%`}
                      </span>
                    </div>
                  )}

                  {/* Domain Total in $M */}
                  <div
                    className="w-36 shrink-0 text-right font-mono tabular-nums"
                    title={exact(group.proposed ?? group.current)}
                  >
                    <div className="text-body-sm font-bold text-foreground">
                      {amount(currentOnly ? group.current : group.proposed)}
                    </div>
                    {!currentOnly && domainDelta !== null && Math.abs(domainDelta) >= 1 && (
                      <div
                        className={`text-body-sm font-semibold ${
                          domainDelta > 0 ? "text-warning" : "text-success"
                        }`}
                      >
                        {signed(domainDelta)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Expanded Programs inside Domain */}
                {open && (
                  <div className="overflow-x-auto border-t border-card-border/60 bg-card">
                    <table className="w-full border-collapse text-left text-body-sm">
                      <tbody className="divide-y divide-card-border/50">
                        {group.visible.map((line) => {
                          const isCancelled =
                            Boolean(line.cancelled) ||
                            (line.programId !== null && cancelledSet.has(line.programId));
                          const control = isCancelled ? null : rateControl?.(line);
                          const isChanged =
                            line.programId !== null && changedIds.has(line.programId);
                          const renewalDelta = rateChangeEffects.get(line.id);
                          const scaledBonuses = scaleLineBonuses(line);
                          const effectivePct = isCancelled
                            ? 0
                            : (line.proposedPercent ?? line.currentPercent ?? 100);
                          const effectStrength = isCancelled
                            ? 0
                            : (line.proposedEffectStrength ??
                              (line.fixed ? 1 : appropriationEffectStrength(effectivePct / 100)));
                          const showRateChangeDelta =
                            !currentOnly &&
                            renewalDelta !== undefined &&
                            renewalDelta !== null &&
                            Math.abs(renewalDelta) >= 0.005;
                          const inForceDelta =
                            line.currentAnnual !== null && line.proposedAnnual !== null
                              ? line.proposedAnnual - line.currentAnnual
                              : null;

                          return (
                            <tr
                              key={line.id}
                              className={`align-middle transition-colors hover:bg-card-elevated/30 ${
                                isCancelled
                                  ? "bg-error/[0.04]"
                                  : isChanged
                                    ? "bg-primary/[0.03]"
                                    : ""
                              }`}
                            >
                              <th
                                scope="row"
                                className="min-w-[15rem] py-2 pl-9 pr-3 text-left font-normal"
                                title={line.description}
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`text-body-sm font-medium ${
                                      isCancelled ? "text-muted line-through" : "text-foreground"
                                    }`}
                                  >
                                    {line.title}
                                  </span>
                                  {line.enactedLevel !== undefined && (
                                    <span
                                      className="rounded border border-card-border bg-background px-1 py-0.2 font-mono text-body-sm text-muted"
                                      title={line.enactedLevelName}
                                    >
                                      L{line.enactedLevel}
                                    </span>
                                  )}
                                  {isCancelled && (
                                    <span className="rounded border border-error/40 bg-error/10 px-1.5 py-0.5 text-body-sm font-semibold text-error">
                                      {t("cancelledRepealed")}
                                    </span>
                                  )}
                                  {!isCancelled && !line.fixed && effectivePct === 0 && (
                                    <span className="rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-body-sm font-semibold text-warning">
                                      {t("zeroKeptAlive")}
                                    </span>
                                  )}
                                  {line.fixed && (
                                    <span className="rounded bg-card-muted px-1.5 py-0.5 text-body-sm text-muted">
                                      {t(`kind.${line.kind}`)}
                                    </span>
                                  )}
                                  {!isCancelled &&
                                    !line.fixed &&
                                    line.currentPercent !== null &&
                                    line.currentPercent !== 100 && (
                                      <span className="font-mono text-body-sm text-muted tabular-nums">
                                        {t("activePercent", { pct: line.currentPercent })}
                                      </span>
                                    )}
                                </div>
                                <BonusImpactPills bonuses={scaledBonuses} compact />
                              </th>

                              {!currentOnly && (
                                <td className="w-[21rem] px-3 py-2">
                                  {isCancelled ? (
                                    <div className="flex items-center justify-end gap-2.5 text-body-sm">
                                      <span className="text-error">{t("repealedToZero")}</span>
                                      {onToggleCancelProgram && line.programId && (
                                        <button
                                          type="button"
                                          onClick={() => onToggleCancelProgram(line.programId!)}
                                          className="rounded-lg border border-card-border bg-card px-2 py-0.5 text-body-sm font-semibold text-foreground hover:border-primary/45"
                                        >
                                          {t("restore")}
                                        </button>
                                      )}
                                    </div>
                                  ) : control ? (
                                    <div className="flex items-center gap-2">
                                      <div className="min-w-0 flex-1">{control}</div>
                                      {onToggleCancelProgram && line.programId && line.editable && (
                                        <button
                                          type="button"
                                          title={t("cancelTooltip", { title: line.title })}
                                          onClick={() => onToggleCancelProgram(line.programId!)}
                                          className="shrink-0 rounded-lg border border-card-border bg-card px-2 py-1 text-body-sm font-medium text-muted hover:border-error/45 hover:text-error"
                                        >
                                          {t("cancel")}
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-end gap-2 font-mono text-body-sm tabular-nums">
                                      <span className="text-muted">{effectivePct}%</span>
                                      <EffectStrengthMeter
                                        fundingPercent={effectivePct}
                                        effectStrength={effectStrength}
                                        compact
                                      />
                                      {hasEscalation &&
                                        !line.fixed &&
                                        line.yearFourPercent !== undefined &&
                                        line.yearFourPercent !== null && (
                                          <span className="text-body-sm text-muted">
                                            Y{durationYears} {line.yearFourPercent}%
                                          </span>
                                        )}
                                    </div>
                                  )}
                                </td>
                              )}

                              <td
                                className="w-[9.5rem] py-2 pl-3 pr-5 text-right font-mono tabular-nums"
                                title={exact(
                                  currentOnly ? line.currentAnnual : line.proposedAnnual
                                )}
                              >
                                <div className="text-body-sm font-semibold text-foreground">
                                  {amount(currentOnly ? line.currentAnnual : line.proposedAnnual)}
                                </div>
                                {showRateChangeDelta && (
                                  <div
                                    className={`text-body-sm font-medium ${
                                      renewalDelta > 0 ? "text-warning" : "text-success"
                                    }`}
                                  >
                                    {t("vsRenewal", { delta: signed(renewalDelta) })}
                                  </div>
                                )}
                                {!showRateChangeDelta &&
                                  !currentOnly &&
                                  inForceDelta !== null &&
                                  Math.abs(inForceDelta) >= 1 && (
                                    <div
                                      className={`text-body-sm font-medium ${
                                        inForceDelta > 0 ? "text-warning" : "text-success"
                                      }`}
                                    >
                                      {signed(inForceDelta)}
                                    </div>
                                  )}
                                {hasEscalation &&
                                  !currentOnly &&
                                  line.yearFourAnnual !== undefined &&
                                  line.yearFourAnnual !== null && (
                                    <div className="text-body-sm text-muted">
                                      Y{durationYears} {amount(line.yearFourAnnual)}
                                    </div>
                                  )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {statement.bookedReference && (
        <div className="border-t border-card-border bg-card-elevated/30 px-5 py-2 text-body-sm text-muted">
          <strong className="font-semibold text-foreground">{t("budgetReference")}</strong>{" "}
          {t("budgetReferenceDetail", {
            amount: amount(statement.bookedReference.total),
            count: statement.bookedReference.lines.length,
          })}
        </div>
      )}
    </section>
  );
}
