"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  MAX_ESCALATION_PERCENT,
  OMNIBUS_PRESET_ANNUAL_RATES,
  OMNIBUS_QUICK_SET_PERCENTS,
} from "@/lib/appropriations/rules";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import {
  numberToTitleWord,
  type NationalBudgetProfile,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import type { SupplyDocketView, SupplySponsor } from "@/lib/appropriations/docketView";
import type { PreviousOmnibusPreset } from "@/lib/appropriations/rules/fiscalPackage";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { TOOLBAR_FIELD_CLASS, ToolbarButton } from "@/components/ui/Toolbar";
import { BILL_PROPOSE_ACTION_COST } from "@shared/constants/legislation";
import { formatPercent } from "@/lib/ui/numbers";

type SupplyDocketStatus = SupplyDocketView["docket"]["status"];
export type OmnibusWorkbenchTab = "spending" | "revenue";

interface OmnibusControlsRibbonProps {
  isUsOmnibus: boolean;
  budgetProfile?: NationalBudgetProfile;
  status: SupplyDocketStatus;
  activeTab?: OmnibusWorkbenchTab;
  onTabChange?: (tab: OmnibusWorkbenchTab) => void;
  hasRevenueTab?: boolean;
  spendingChangesCount?: number;
  revenueChangesCount?: number;
  previousOmnibus?: PreviousOmnibusPreset | null;
  onImportPrevious?: () => void;
  importedLabel?: string;
  onNudgeAllTaxes?: (deltaPp: number) => void;
  onResetTaxes?: () => void;
  periodStart: number;
  currentPeriodStart: number;
  nextPeriodStart: number;
  onPeriodStartChange: (next: number) => void;
  kind: "annual" | "continuation" | "omnibus";
  onKindChange: (next: "annual" | "continuation" | "omnibus") => void;
  sponsors: SupplySponsor[];
  sponsorIndex: number;
  onSponsorIndexChange: (idx: number) => void;
  canInteract: boolean;
  canFile: boolean;
  busy: boolean;
  billId: string;
  billName: string;
  billHref: string;
  risk: boolean;
  error: string;
  activeQuickSet: number | null;
  onQuickSetAll: (pct: number) => void;
  onResetAll: () => void;
  autoIncreaseEnabled: boolean;
  onAutoIncreaseToggle: (enabled: boolean) => void;
  autoIncreaseMode: "economic" | "preset";
  onAutoIncreaseModeChange: (mode: "economic" | "preset") => void;
  presetAnnualRate: string;
  onPresetAnnualRateChange: (val: string) => void;
  economicCombinedRate: number;
  economicGdpGrowth: number;
  economicInflationRate: number;
}

const field = TOOLBAR_FIELD_CLASS;

export function OmnibusControlsRibbon(props: OmnibusControlsRibbonProps) {
  const t = useTranslations("appropriations.controls");
  const tStatus = useTranslations("appropriations.status");
  const {
    isUsOmnibus,
    budgetProfile,
    status,
    activeTab = "spending",
    onTabChange,
    hasRevenueTab = false,
    spendingChangesCount = 0,
    revenueChangesCount = 0,
    previousOmnibus = null,
    onImportPrevious,
    importedLabel = "",
    onNudgeAllTaxes,
    onResetTaxes,
    periodStart,
    currentPeriodStart,
    nextPeriodStart,
    onPeriodStartChange,
    kind,
    onKindChange,
    sponsors,
    sponsorIndex,
    onSponsorIndexChange,
    canInteract,
    canFile,
    busy,
    billId,
    billName,
    billHref,
    risk,
    error,
    activeQuickSet,
    onQuickSetAll,
    onResetAll,
    autoIncreaseEnabled,
    onAutoIncreaseToggle,
    autoIncreaseMode,
    onAutoIncreaseModeChange,
    presetAnnualRate,
    onPresetAnnualRateChange,
    economicCombinedRate,
    economicGdpGrowth,
    economicInflationRate,
  } = props;

  const sponsor = sponsors[sponsorIndex];
  const isOmnibusKind = kind === "omnibus";
  const durationYears = budgetProfile?.durationYears ?? 4;
  const durationWordLower = numberToTitleWord(durationYears).toLowerCase();
  const shortMeasureNoun = budgetProfile?.cosmetic.shortMeasureNoun ?? "omnibus";
  const measureOptionLabel = budgetProfile?.cosmetic.measureLabel ?? "4-year omnibus";
  const continuationOptionLabel =
    budgetProfile?.cosmetic.continuationLabel ?? t("continuationFallback");
  const originChamberShort = budgetProfile?.originChamberShortName ?? "House";
  const executiveTitle = budgetProfile?.executiveTitle ?? "President";
  const showSlidersToolbar =
    canInteract && (kind === "omnibus" || kind === "annual") && activeTab === "spending";
  const showTaxToolbar = canInteract && isOmnibusKind && hasRevenueTab && activeTab === "revenue";

  return (
    <section
      aria-label={t("sectionAria")}
      className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
    >
      <h2 className="sr-only">{tStatus(status)}</h2>

      {/* Row 0: Tabs (Spending | Revenue & Taxes) + Import Previous + Period / Measure / Sponsor */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-card-border px-4 pt-2 sm:px-5">
        <div className="flex flex-wrap items-end gap-3">
          {hasRevenueTab && onTabChange ? (
            <div
              className="flex gap-0.5 overflow-x-auto"
              role="tablist"
              aria-label={t("sectionsAria")}
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "spending"}
                onClick={() => onTabChange("spending")}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                  activeTab === "spending"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                <span>{t("tabSpending")}</span>
                {spendingChangesCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-px font-mono text-body-sm tabular-nums ${
                      activeTab === "spending"
                        ? "bg-primary/15 text-primary"
                        : "bg-card-elevated text-muted"
                    }`}
                  >
                    {spendingChangesCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "revenue"}
                onClick={() => onTabChange("revenue")}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-body-sm font-medium transition-colors ${
                  activeTab === "revenue"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                <span>{t("tabRevenue")}</span>
                {revenueChangesCount > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-px font-mono text-body-sm tabular-nums ${
                      activeTab === "revenue"
                        ? "bg-primary/15 text-primary"
                        : "bg-card-elevated text-muted"
                    }`}
                  >
                    {revenueChangesCount}
                  </span>
                )}
              </button>
            </div>
          ) : (
            <span className="pb-2 text-body-sm font-semibold text-foreground">
              {tStatus(status)}
            </span>
          )}

          {isUsOmnibus && isOmnibusKind && canInteract && onImportPrevious && (
            <ToolbarButton
              disabled={busy || !previousOmnibus}
              title={
                previousOmnibus
                  ? t("importPreviousTitle", { title: previousOmnibus.title })
                  : t("importPreviousNone", { noun: shortMeasureNoun })
              }
              onClick={onImportPrevious}
            >
              {t("importPrevious", { noun: shortMeasureNoun })}
            </ToolbarButton>
          )}
          {importedLabel && (
            <span className="text-body-sm font-medium text-primary">
              {t("importedLabel", { label: importedLabel })}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-body-sm text-muted">
            <span className="sr-only">
              {isUsOmnibus ? t("omnibusStartPeriod") : t("fiscalPeriod")}
            </span>
            <select
              aria-label={isUsOmnibus ? t("omnibusStartPeriod") : t("fiscalPeriod")}
              className={field}
              value={periodStart}
              disabled={busy || Boolean(billId)}
              onChange={(event) => onPeriodStartChange(Number(event.target.value))}
            >
              <option value={currentPeriodStart}>
                {t("currentPeriod", { turn: currentPeriodStart })}
              </option>
              <option value={nextPeriodStart}>{t("nextPeriod", { turn: nextPeriodStart })}</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-body-sm text-muted">
            <span className="sr-only">{t("measure")}</span>
            <select
              aria-label={t("measure")}
              className={field}
              value={kind}
              disabled={busy || Boolean(billId)}
              onChange={(event) =>
                onKindChange(event.target.value as "annual" | "continuation" | "omnibus")
              }
            >
              {isUsOmnibus ? (
                <option value="omnibus">{measureOptionLabel}</option>
              ) : (
                <option value="annual">{t("annualAppropriations")}</option>
              )}
              <option value="continuation">{continuationOptionLabel}</option>
            </select>
          </label>

          {sponsors.length > 1 && (
            <select
              aria-label={t("fileThrough")}
              className={field}
              value={sponsorIndex}
              disabled={busy || Boolean(billId)}
              onChange={(event) => onSponsorIndexChange(Number(event.target.value))}
            >
              {sponsors.map((item, idx) => (
                <option key={`${item.chamber}:${item.label}`} value={idx}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Row 1: Contextual Quick Controls (Spending sliders or Tax nudges) + Auto-increase + Submit */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-card-elevated/30 px-4 py-2.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          {showSlidersToolbar && (
            <div className="flex flex-wrap items-center gap-2" aria-label={t("sliderPresetsAria")}>
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                {t("setAll")}
              </span>
              <div className={`${PILL_TRACK} flex-wrap`}>
                {OMNIBUS_QUICK_SET_PERCENTS.map((pct) => {
                  const selected = activeQuickSet === pct;
                  const effPct = Math.round(appropriationEffectStrength(pct / 100) * 100);
                  return (
                    <button
                      key={pct}
                      type="button"
                      disabled={busy}
                      title={t("sliderEffectTooltip", { pct, effPct })}
                      className={`h-7 px-2 font-mono text-body-sm tabular-nums ${pillClass(selected)}`}
                      onClick={() => onQuickSetAll(pct)}
                    >
                      {pct}%
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                disabled={busy}
                className="rounded-full border border-card-border bg-card px-2.5 py-0.5 text-body-sm font-medium text-muted hover:bg-card-elevated hover:text-foreground"
                onClick={onResetAll}
              >
                {t("reset")}
              </button>
            </div>
          )}

          {showTaxToolbar && onNudgeAllTaxes && (
            <div className="flex flex-wrap items-center gap-2" aria-label={t("quickTaxAria")}>
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                {t("allTaxes")}
              </span>
              <div className={PILL_TRACK}>
                {[-5, -2, 2, 5].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    disabled={busy}
                    onClick={() => onNudgeAllTaxes(delta)}
                    className={`px-2.5 py-0.5 font-mono text-body-sm tabular-nums ${pillClass(false)}`}
                  >
                    {delta > 0 ? `+${delta}pp` : `${delta}pp`}
                  </button>
                ))}
              </div>
              {onResetTaxes && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onResetTaxes}
                  className="rounded-full border border-card-border bg-card px-2.5 py-0.5 text-body-sm font-medium text-muted hover:bg-card-elevated hover:text-foreground"
                >
                  {t("resetTaxes")}
                </button>
              )}
            </div>
          )}

          {isUsOmnibus && isOmnibusKind && canInteract && activeTab === "spending" && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 border-l border-card-border pl-3 text-body-sm font-medium text-foreground">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 rounded accent-primary"
                checked={autoIncreaseEnabled}
                disabled={busy}
                onChange={(event) => onAutoIncreaseToggle(event.target.checked)}
              />
              <span>{t("autoIncrease")}</span>
            </label>
          )}

          {isUsOmnibus &&
            isOmnibusKind &&
            canInteract &&
            activeTab === "spending" &&
            autoIncreaseEnabled && (
              <div className="flex flex-wrap items-center gap-2.5 text-body-sm">
                <label
                  className="inline-flex cursor-pointer items-center gap-1.5 text-foreground"
                  title={t("economicTooltip", {
                    gdp: formatPercent(economicGdpGrowth, 1),
                    inflation: formatPercent(economicInflationRate, 1),
                  })}
                >
                  <input
                    type="radio"
                    name="omnibus-escalation-mode"
                    className="accent-primary"
                    checked={autoIncreaseMode === "economic"}
                    disabled={busy}
                    onChange={() => onAutoIncreaseModeChange("economic")}
                  />
                  <span>{t("growEconomic", { rate: formatPercent(economicCombinedRate, 1) })}</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-1.5 text-foreground">
                  <input
                    type="radio"
                    name="omnibus-escalation-mode"
                    className="accent-primary"
                    checked={autoIncreaseMode === "preset"}
                    disabled={busy}
                    onChange={() => onAutoIncreaseModeChange("preset")}
                  />
                  <span>{t("growPreset")}</span>
                </label>

                {autoIncreaseMode === "preset" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className={`${PILL_TRACK} flex-wrap`}>
                      {OMNIBUS_PRESET_ANNUAL_RATES.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          disabled={busy}
                          className={`px-2 py-0.5 font-mono text-body-sm tabular-nums ${pillClass(
                            presetAnnualRate === String(rate)
                          )}`}
                          onClick={() => onPresetAnnualRateChange(String(rate))}
                        >
                          {t("presetRatePill", { rate })}
                        </button>
                      ))}
                    </div>
                    <input
                      aria-label={t("customEscalationAria")}
                      type="number"
                      min={1}
                      max={MAX_ESCALATION_PERCENT}
                      step={1}
                      disabled={busy}
                      className={`${field} w-14 px-1.5 py-0.5 text-right font-mono tabular-nums`}
                      value={presetAnnualRate}
                      onChange={(event) => onPresetAnnualRateChange(event.target.value)}
                    />
                    <span className="text-muted">%</span>
                  </div>
                )}
              </div>
            )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {error && (
            <span role="alert" className="text-body-sm font-medium text-error">
              {error}
            </span>
          )}

          {billId ? (
            <div className="flex items-center gap-2.5">
              <span role="status" className="text-body-sm font-semibold text-success">
                {t("billIntroduced")}
              </span>
              <Link
                href={billHref}
                className="rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground"
              >
                {t("viewBillAndVote")}
              </Link>
            </div>
          ) : canFile && sponsor ? (
            <button
              type="submit"
              disabled={busy}
              title={
                sponsor.adminOverride
                  ? t("submitTitleAdmin", { billName })
                  : t("submitTitleSponsor", {
                      billName,
                      sponsorLabel: sponsor.label,
                      cost: BILL_PROPOSE_ACTION_COST,
                    })
              }
              className="rounded-lg bg-primary px-4 py-1.5 text-body-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy
                ? t("submitting")
                : risk
                  ? t("confirmElectionRisk")
                  : isUsOmnibus && isOmnibusKind
                    ? t("introduceOmnibus", {
                        durationWord: durationWordLower,
                        noun: shortMeasureNoun,
                        chamber: originChamberShort,
                      })
                    : t("fileFundingBill")}
            </button>
          ) : (
            <span className="text-body-sm text-muted">{t("previewOnly", { executiveTitle })}</span>
          )}
        </div>
      </div>
    </section>
  );
}
