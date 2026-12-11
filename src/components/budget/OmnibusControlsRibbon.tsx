"use client";

import Link from "next/link";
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

const field =
  "rounded-lg border border-card-border bg-background px-2.5 py-1 text-body-sm text-foreground focus:border-primary focus:outline-none";

const STATUS_HEADINGS: Record<SupplyDocketStatus, string> = {
  opening: "Opening funding",
  funded: "Funding in force",
  continuation: "Temporary funding in force",
  transition: "Post-election transition funding in force",
  partial: "Partial government shutdown",
  shutdown: "Government shutdown",
};

export function OmnibusControlsRibbon(props: OmnibusControlsRibbonProps) {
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
    budgetProfile?.cosmetic.continuationLabel ?? "Continuing resolution (4t)";
  const originChamberShort = budgetProfile?.originChamberShortName ?? "House";
  const executiveTitle = budgetProfile?.executiveTitle ?? "President";
  const showSlidersToolbar =
    canInteract && (kind === "omnibus" || kind === "annual") && activeTab === "spending";
  const showTaxToolbar = canInteract && isOmnibusKind && hasRevenueTab && activeTab === "revenue";

  return (
    <section
      aria-label="Appropriations drafting controls"
      className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
    >
      <h2 className="sr-only">{STATUS_HEADINGS[status]}</h2>

      {/* Row 0: Tabs (Spending | Revenue & Taxes) + Import Previous + Period / Measure / Sponsor */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-card-border px-4 py-2.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-2.5">
          {hasRevenueTab && onTabChange ? (
            <div className={PILL_TRACK} role="tablist" aria-label="Omnibus sections">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "spending"}
                onClick={() => onTabChange("spending")}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-body-sm ${pillClass(
                  activeTab === "spending"
                )}`}
              >
                <span>Spending</span>
                {spendingChangesCount > 0 && (
                  <span className="rounded-full bg-background/70 px-1.5 font-mono text-body-sm tabular-nums">
                    {spendingChangesCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "revenue"}
                onClick={() => onTabChange("revenue")}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-body-sm ${pillClass(
                  activeTab === "revenue"
                )}`}
              >
                <span>Revenue &amp; Taxes</span>
                {revenueChangesCount > 0 && (
                  <span className="rounded-full bg-background/70 px-1.5 font-mono text-body-sm tabular-nums">
                    {revenueChangesCount}
                  </span>
                )}
              </button>
            </div>
          ) : (
            <span className="text-body-sm font-semibold text-foreground">
              {STATUS_HEADINGS[status]}
            </span>
          )}

          {isUsOmnibus && isOmnibusKind && canInteract && onImportPrevious && (
            <button
              type="button"
              disabled={busy || !previousOmnibus}
              title={
                previousOmnibus
                  ? `Load sliders, taxes, and subsidies from "${previousOmnibus.title}"`
                  : `No previous ${shortMeasureNoun} is on file to import`
              }
              onClick={onImportPrevious}
              className="rounded-lg border border-card-border bg-card-elevated/40 px-2.5 py-1 text-body-sm font-medium text-foreground transition-colors hover:border-primary/45 hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-45"
            >
              Import previous {shortMeasureNoun}
            </button>
          )}
          {importedLabel && (
            <span className="text-body-sm font-medium text-primary-ink">
              Imported: {importedLabel}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-body-sm text-muted">
            <span className="sr-only">
              {isUsOmnibus ? "Omnibus start period" : "Fiscal period"}
            </span>
            <select
              aria-label={isUsOmnibus ? "Omnibus start period" : "Fiscal period"}
              className={field}
              value={periodStart}
              disabled={busy || Boolean(billId)}
              onChange={(event) => onPeriodStartChange(Number(event.target.value))}
            >
              <option value={currentPeriodStart}>Current period (turn {currentPeriodStart})</option>
              <option value={nextPeriodStart}>Next period (turn {nextPeriodStart})</option>
            </select>
          </label>

          <label className="inline-flex items-center gap-1.5 text-body-sm text-muted">
            <span className="sr-only">Measure</span>
            <select
              aria-label="Measure"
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
                <option value="annual">Annual appropriations</option>
              )}
              <option value="continuation">{continuationOptionLabel}</option>
            </select>
          </label>

          {sponsors.length > 1 && (
            <select
              aria-label="File through"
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
            <div
              className="flex flex-wrap items-center gap-2"
              aria-label="Automatic slider presets"
            >
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                Set all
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
                      title={`${pct}% funding produces ${effPct}% direct law effect (diminishing returns)`}
                      className={`px-2 py-0.5 font-mono text-body-sm tabular-nums ${pillClass(selected)}`}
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
                Reset
              </button>
            </div>
          )}

          {showTaxToolbar && onNudgeAllTaxes && (
            <div className="flex flex-wrap items-center gap-2" aria-label="Quick tax adjustments">
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                All taxes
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
                  Reset taxes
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
              <span>Auto-increase spending every year</span>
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
                  title={`GDP ${formatPercent(economicGdpGrowth, 1)} + inflation ${formatPercent(economicInflationRate, 1)}`}
                >
                  <input
                    type="radio"
                    name="omnibus-escalation-mode"
                    className="accent-primary"
                    checked={autoIncreaseMode === "economic"}
                    disabled={busy}
                    onChange={() => onAutoIncreaseModeChange("economic")}
                  />
                  <span>
                    Grow with GDP and inflation ({formatPercent(economicCombinedRate, 1)}/yr)
                  </span>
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
                  <span>Grow at a preset annual rate</span>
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
                          +{rate}%/yr
                        </button>
                      ))}
                    </div>
                    <input
                      aria-label="Custom annual increase percent"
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
                Bill introduced
              </span>
              <Link
                href={billHref}
                className="rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground"
              >
                View the bill and vote
              </Link>
            </div>
          ) : canFile && sponsor ? (
            <button
              type="submit"
              disabled={busy}
              title={
                sponsor.adminOverride
                  ? `${billName} · Admin override (no action cost)`
                  : `${billName} · ${sponsor.label} (${BILL_PROPOSE_ACTION_COST} AP)`
              }
              className="rounded-lg bg-primary px-4 py-1.5 text-body-sm font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy
                ? "Submitting..."
                : risk
                  ? "Confirm election risk and file bill"
                  : isUsOmnibus && isOmnibusKind
                    ? `Introduce ${durationWordLower}-year ${shortMeasureNoun} in the ${originChamberShort}`
                    : "File funding bill"}
            </button>
          ) : (
            <span className="text-body-sm text-muted">
              Preview only ({executiveTitle} or delegate files)
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
