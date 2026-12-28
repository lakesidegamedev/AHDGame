"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Slider } from "@/components/ui/Slider";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { MAX_SUPPLY_PERCENT } from "@/lib/appropriations/rules";
import type {
  OmnibusSubsidyChange,
  ProjectedOmnibusSubsidies,
  ProjectedSubsidyLine,
} from "@/lib/appropriations/rules/fiscalPackage";
import { formatPercentagePoints } from "@/lib/ui/numbers";
import {
  formatBudgetAmount,
  formatExactCurrency,
  formatSignedBudgetAmount,
  usesCompactBudgetScale,
} from "./supplyMoneyFormat";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

function SubsidyControlRow({
  line,
  currencyCode,
  compact,
  canInteract,
  busy,
  highlight = false,
  onChange,
}: {
  line: ProjectedSubsidyLine;
  currencyCode: string;
  compact: boolean;
  canInteract: boolean;
  busy: boolean;
  highlight?: boolean;
  onChange: (change: OmnibusSubsidyChange) => void;
}) {
  const t = useTranslations("appropriations.subsidies");
  const budgetFmt = useBudgetCurrencyFormat(currencyCode);
  const fmt = (v: number | null | undefined) =>
    budgetFmt.formatCompact(v, { compactScale: compact });
  const fmtSigned = (v: number | null | undefined) =>
    budgetFmt.formatCompact(v, { compactScale: compact, signed: true });
  const exact = (v: number | null | undefined) => budgetFmt.formatFull(v);

  const active = line.proposedPercent > 0;
  const changed =
    line.proposedPercent !== (line.currentActive ? line.currentPercent : 0) ||
    (active && line.proposedDomesticOnly !== line.currentDomesticOnly);
  const qualifyingCount = line.proposedDomesticOnly
    ? line.qualifyingSectorsDomestic
    : line.qualifyingSectorsAll;

  return (
    <div
      className={`rounded-lg border px-3.5 py-2.5 transition-colors ${
        highlight
          ? "border-primary/35 bg-primary/[0.04]"
          : changed
            ? "border-primary/30 bg-primary/[0.02]"
            : "border-card-border bg-card"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body-sm font-semibold text-foreground">{line.label}</span>
            {active ? (
              <span className="rounded-full border border-success/35 bg-success/10 px-2 py-0.5 font-mono text-body-sm font-semibold text-success tabular-nums">
                {t("marginBadge", { bonus: formatPercentagePoints(line.proposedMarginBonusPp, 1) })}
              </span>
            ) : (
              <span className="rounded-full bg-card-muted px-2 py-0.5 text-body-sm text-muted">
                {t("offBadge")}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {t("qualifying", { count: qualifyingCount })}
          </div>
        </div>

        <div className="text-right font-mono tabular-nums" title={exact(line.proposedAnnualCost)}>
          <div className="text-body-sm font-bold text-foreground">
            {fmt(line.proposedAnnualCost)}
          </div>
          {Math.abs(line.annualCostDelta) >= 1 && (
            <div
              className={`text-body-sm font-semibold ${
                line.annualCostDelta > 0 ? "text-warning" : "text-success"
              }`}
            >
              {fmtSigned(line.annualCostDelta)}
            </div>
          )}
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className={PILL_TRACK} role="group" aria-label={t("scopeAria", { label: line.label })}>
          <button
            type="button"
            disabled={busy || !canInteract}
            onClick={() =>
              onChange({
                scopeType: line.scopeType,
                ...(line.targetSectorType ? { targetSectorType: line.targetSectorType } : {}),
                domesticOnly: false,
                percent: line.proposedPercent,
              })
            }
            className={`px-2 py-0.5 text-body-sm ${pillClass(!line.proposedDomesticOnly)}`}
          >
            {t("allCorps")}
          </button>
          <button
            type="button"
            disabled={busy || !canInteract}
            onClick={() =>
              onChange({
                scopeType: line.scopeType,
                ...(line.targetSectorType ? { targetSectorType: line.targetSectorType } : {}),
                domesticOnly: true,
                percent: line.proposedPercent,
              })
            }
            className={`px-2 py-0.5 text-body-sm ${pillClass(line.proposedDomesticOnly)}`}
          >
            {t("domesticOnly")}
          </button>
        </div>

        <div className="flex min-w-[11rem] flex-1 items-center gap-2">
          <div className="min-w-0 flex-1">
            <Slider
              aria-label={t("sliderAria", { label: line.label })}
              min={0}
              max={MAX_SUPPLY_PERCENT}
              step={10}
              disabled={busy || !canInteract}
              variant={active ? "success" : "primary"}
              value={line.proposedPercent}
              onChange={(e) =>
                onChange({
                  scopeType: line.scopeType,
                  ...(line.targetSectorType ? { targetSectorType: line.targetSectorType } : {}),
                  domesticOnly: line.proposedDomesticOnly,
                  percent: Number(e.target.value),
                })
              }
            />
          </div>
          <span className="w-10 shrink-0 text-right font-mono text-body-sm font-semibold tabular-nums text-foreground">
            {line.proposedPercent}%
          </span>
        </div>
      </div>
    </div>
  );
}

export function OmnibusSubsidyPanel({
  subsidies,
  currencyCode,
  referenceTotal,
  canInteract,
  busy,
  hasChanges,
  onSetSubsidy,
  onResetSubsidies,
}: {
  subsidies: ProjectedOmnibusSubsidies;
  currencyCode: string;
  referenceTotal: number | null;
  canInteract: boolean;
  busy: boolean;
  hasChanges: boolean;
  onSetSubsidy: (change: OmnibusSubsidyChange) => void;
  onResetSubsidies: () => void;
}) {
  const t = useTranslations("appropriations.subsidies");
  const [open, setOpen] = useState(false);

  const compact = usesCompactBudgetScale(
    Math.max(referenceTotal ?? 0, subsidies.proposedTotalAnnualCost)
  );
  const fmt = (v: number | null | undefined) => formatBudgetAmount(v, currencyCode, compact);
  const fmtSigned = (v: number | null | undefined) =>
    formatSignedBudgetAmount(v, currencyCode, compact);
  const exact = (v: number | null | undefined) => formatExactCurrency(v, currencyCode);

  const activeCount =
    (subsidies.economyWide.proposedPercent > 0 ? 1 : 0) +
    subsidies.sectors.filter((s) => s.proposedPercent > 0).length;

  return (
    <section
      aria-label={t("sectionAria")}
      className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-card-elevated/35"
      >
        <div className="flex items-center gap-2.5">
          <svg
            aria-hidden
            className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "" : "-rotate-90"}`}
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
              clipRule="evenodd"
            />
          </svg>
          <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-gold" />
          <h2 className="text-body font-semibold text-foreground">{t("heading")}</h2>
          <span className="rounded-full bg-card-muted px-2 py-0.5 font-mono text-body-sm text-muted tabular-nums">
            {t("activeCount", { count: activeCount })}
          </span>
          {hasChanges && (
            <span className="rounded-full border border-primary/35 bg-primary/10 px-2 py-0.5 text-body-sm font-semibold text-primary">
              {t("modified")}
            </span>
          )}
        </div>

        <div
          className="flex items-baseline gap-2 font-mono text-body-sm tabular-nums"
          title={exact(subsidies.proposedTotalAnnualCost)}
        >
          <span className="font-bold text-foreground">
            {t("perYear", { amount: fmt(subsidies.proposedTotalAnnualCost) })}
          </span>
          {Math.abs(subsidies.annualCostDelta) >= 1 && (
            <span
              className={`font-semibold ${
                subsidies.annualCostDelta > 0 ? "text-warning" : "text-success"
              }`}
            >
              {fmtSigned(subsidies.annualCostDelta)}
            </span>
          )}
        </div>
      </button>

      {open && (
        <div className="space-y-3 border-t border-card-border bg-card-elevated/15 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
            <span>{t("description")}</span>
            {canInteract && hasChanges && (
              <button
                type="button"
                disabled={busy}
                onClick={onResetSubsidies}
                className="rounded-full border border-card-border bg-card px-2.5 py-0.5 text-body-sm font-medium text-muted hover:bg-card-elevated hover:text-foreground"
              >
                {t("reset")}
              </button>
            )}
          </div>

          <SubsidyControlRow
            line={subsidies.economyWide}
            currencyCode={currencyCode}
            compact={compact}
            canInteract={canInteract}
            busy={busy}
            highlight
            onChange={onSetSubsidy}
          />

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {subsidies.sectors.map((sector) => (
              <SubsidyControlRow
                key={sector.targetSectorType}
                line={sector}
                currencyCode={currencyCode}
                compact={compact}
                canInteract={canInteract}
                busy={busy}
                onChange={onSetSubsidy}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
