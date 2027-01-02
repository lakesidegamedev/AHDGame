"use client";
import type { ReactNode } from "react";
import type { GuidedLegislationModalViewContext } from "./GuidedLegislationModal";
import type { SubsidyScope } from "./GuidedLegislationModal";
import { OptionLeanBadges, TaxLeanBadges } from "./LegislationLeanBadges";
import { LiveFiscalImpactPreviewPanel } from "./LiveFiscalImpactPreviewPanel";
import {
  changeClass,
  formatConditionPointsDelta,
  metricDirectionClass,
  money,
  positionRungLabel,
} from "./guidedLegislationFormat";

import type { CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { formatLocalAmount } from "@/lib/utils/formattersCore";
import { SUBSIDY_MARGIN_BONUS } from "@/lib/subsidies/rules/subsidyCost";

import {
  BILL_PROPOSE_ACTION_COST,
  CUSTOM_BILL_BODY_MAX_LENGTH,
  getProvisionCostTotal,
  MAX_PROVISIONS,
} from "@shared/constants/legislation";

import {
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import { SubsidySectorSelect } from "@/components/bills/SubsidySectorSelect";
import { TariffProvisionEditor } from "@/components/bills/TariffProvisionEditor";
import { EmbargoProvisionEditor } from "@/components/bills/EmbargoProvisionEditor";
import { CorporateOperatingLimitEditor } from "@/components/bills/CorporateOperatingLimitEditor";
import {
  CORPORATE_OPERATING_LIMIT_PERCENT,
  CORPORATE_OPERATING_LIMIT_TURNS,
} from "@/lib/corporations/rules/corporateOperatingLimits";
import {
  toPayload as embargoToPayload,
  validateRows as validateEmbargoRows,
} from "@/components/bills/embargoProvisionTypes";

import { lawLeverNote, lawLeverNotes } from "@/lib/resetLegislation/rules/lawLevers";
import { JOBS_LAW_FAMILY, jobsLawNote } from "@/lib/labour/rules/jobsLaw";
import { GuidedUnionLawEditor, unionLawLabel } from "./GuidedUnionLawEditor";
import {
  constitutionalReformLabel,
  GuidedConstitutionalReformEditor,
} from "./GuidedConstitutionalReformEditor";
import { GuidedStimulusChecksEditor, stimulusChecksLabel } from "./GuidedStimulusChecksEditor";
import { GuidedFamilyPicker, GuidedStartingPicker } from "./GuidedFamilyPicker";
import {
  GuidedUpperChamberReformEditor,
  upperChamberReformLabel,
} from "./GuidedUpperChamberReformEditor";
import { formatEmbargoProvisionLabel } from "@/lib/legislature/embargoProvisionLabel";

export function renderGuidedLegislationModalView(
  context: GuidedLegislationModalViewContext
): ReactNode {
  const {
    SUBSIDIES_DOMAIN,
    SUBSIDY_ACTIONS,
    TAXES_DOMAIN,
    TRADE_DOMAIN,
    UNION_LAW_DOMAIN,
    unionLaw,
    canOfferUnionLaw,
    CONSTITUTIONAL_REFORM_DOMAIN,
    constitutionalReform,
    canOfferConstitutionalReform,
    UPPER_CHAMBER_REFORM_DOMAIN,
    upperChamberReform,
    canOfferUpperChamberReform,
    STIMULUS_CHECKS_DOMAIN,
    stimulusChecks,
    canOfferStimulusChecks,
    addLawToDraft,
    addStimulusChecksToDraft,
    addSubsidyToDraft,
    addTaxToDraft,
    addTariffsToDraft,
    adminOverride,
    agencyName,
    availableTaxes,
    beginAnother,
    bodyLimit,
    bodyTooLong,
    canOfferTrade,
    canOfferTariffs,
    canReturnToBill,
    canSubmit,
    catalog,
    chamber,
    chambers,
    clearSelection,
    countryCurrencyCode,
    countryId,
    domain,
    domains,
    domesticOnlyLabel,
    draft,
    embargoRows,
    tariffRows,
    operatingLimit,
    setOperatingLimit,
    tradeMode,
    enabledCountryIds,
    family,
    familySearch,
    hasActiveBill,
    isCustomBill,
    legacyTaxes,
    liveTaxStepPreview,
    liveDraftFiscalPreview,
    loadError,
    matchingFamilies,
    marginalMetricEffect,
    activeLevers,
    metric,
    metricEffectIndicator,
    metricName,
    metrics,
    onClose,
    partyNppUsesStateStrength,
    option,
    path,
    queue,
    returnToBill,
    setChamber,
    setDomain,
    setDraft,
    setEmbargoRows,
    setFamilySearch,
    setTariffRows,
    setTradeMode,
    setMetric,
    setPath,
    setSelectedChoice,
    setSelectedFamilyId,
    setSelectedTaxId,
    setStep,
    setSubsidyAction,
    setSubsidyDomesticOnly,
    setSubsidyScope,
    setSubsidySector,
    setSummary,
    setTaxRate,
    setTitle,
    showToast,
    step,
    steps,
    submit,
    submitting,
    subsidyAction,
    subsidyDomesticOnly,
    subsidyScope,
    subsidySector,
    subsidyTargetKey,
    subsidyTargetLabel,
    subsidyValid,
    summary,
    t,
    targetNppId,
    tax,
    taxEstimate,
    taxRate,
    taxRateValid,
    taxRevenueDelta,
    title,
  } = context;

  const hasTariffDraft = draft.some((provision) => provision.kind === "tariff");
  const leverNoteOptions = activeLevers
    ? {
        minimumWageLawActive: activeLevers.wageFloor,
        monopolyChargeActive: activeLevers.monopolyCharge,
      }
    : undefined;
  const leverNotesFor = (
    familyId: string,
    choice: string,
    currentChoice: string,
    overseeingSeatId: string | null
  ): string[] => {
    if (overseeingSeatId === null) return [];
    const primary = lawLeverNote(familyId, choice, currentChoice, leverNoteOptions);
    const all = lawLeverNotes(familyId, choice, currentChoice);
    if (all.length === 0) return primary ? [primary] : [];
    if (primary === null) return all.slice(1);
    return [primary, ...all.slice(1).filter((note) => note !== primary)];
  };
  const provisionCost = getProvisionCostTotal(
    isCustomBill ? 0 : draft.filter((p) => p.kind !== "embargo" && p.kind !== "tariff").length
  );
  const regionPlural = getCountryClientConfig(countryId)?.regionLabelPlural;
  const leaveToRegionsLabel =
    regionPlural === "States"
      ? "Leave it to the States"
      : regionPlural
        ? `Leave it to the ${regionPlural}`
        : "Leave it to local regions";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4 py-8">
      <div className="my-auto w-full max-w-5xl rounded-2xl border border-card-border bg-card shadow-modal">
        <header className="flex items-start justify-between border-b border-card-border p-5">
          <div>
            <h2 className="text-heading font-semibold">
              {queue ? "Queue a bill" : "Draft a bill"}
            </h2>
            <p className="mt-1 text-body-sm text-muted">
              {isCustomBill ? t("noEffects") : `Add up to ${MAX_PROVISIONS} provisions.`}{" "}
              {partyNppUsesStateStrength
                ? t("statePartyStrengthCostHeader", {
                    npi: provisionCost,
                  })
                : `Costs ${BILL_PROPOSE_ACTION_COST} action points and ${provisionCost} national influence at the current draft size.`}
              {queue
                ? " The chosen NPP introduces the bill next turn. The cost is refunded if the bill is cancelled."
                : null}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {canReturnToBill ? (
              <button
                type="button"
                onClick={returnToBill}
                className="rounded-lg border border-card-border px-3 py-2 text-body font-medium hover:border-primary hover:text-primary"
              >
                Back to bill
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="text-heading text-muted"
            >
              ×
            </button>
          </div>
        </header>

        <div className="border-b border-card-border px-5 py-3">
          <div className="flex flex-wrap gap-2">
            {steps.map((candidate) => {
              const className = `rounded px-2 py-1 text-body-sm ${step === candidate.id ? "bg-primary text-white" : "bg-background text-muted"}`;
              return candidate.id === "overview" && canReturnToBill ? (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={returnToBill}
                  className={`${className} hover:text-primary`}
                >
                  {candidate.label}
                </button>
              ) : (
                <span key={candidate.id} className={className}>
                  {candidate.label}
                </span>
              );
            })}
          </div>
        </div>

        <div className="max-h-[72vh] overflow-y-auto p-5">
          {(hasActiveBill || !canSubmit) && !adminOverride ? (
            <div className="mb-4 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-warning">
              {t("activeBillProposalBlocked")}
            </div>
          ) : null}
          {loadError && !isCustomBill ? (
            <div
              role="alert"
              className="rounded-lg border border-error/40 bg-error/10 p-4 text-body text-error"
            >
              {loadError}
            </div>
          ) : null}
          {!catalog && !loadError && !isCustomBill ? (
            <p className="text-body text-muted">Loading laws...</p>
          ) : null}
          {catalog || step === "starting" || step === "overview" ? (
            <>
              {step === "starting" ? (
                <GuidedStartingPicker
                  path={path}
                  domain={domain}
                  metric={metric}
                  domains={domains}
                  metrics={metrics}
                  allFamilies={catalog?.families ?? []}
                  catalogLoaded={Boolean(catalog)}
                  familySearch={familySearch}
                  setFamilySearch={setFamilySearch}
                  hasQueue={Boolean(queue)}
                  labels={{
                    startingHelp: t("startingHelp"),
                    byDomain: t("byDomain"),
                    byMetric: t("byMetric"),
                    customBill: t("customBill"),
                  }}
                  onSelectPath={(value) => {
                    setPath(value);
                    setDomain("");
                    setMetric("");
                    setFamilySearch("");
                    if (value === "custom") {
                      setDraft([]);
                      clearSelection();
                      setStep("overview");
                    }
                  }}
                  onSelectDomain={(value) => {
                    setDomain(value);
                    if (!value) return;
                    setFamilySearch("");
                    clearSelection();
                    setStep("family");
                  }}
                  onSelectMetric={(value) => {
                    setMetric(value);
                    if (!value) return;
                    setFamilySearch("");
                    clearSelection();
                    setStep("family");
                  }}
                  onBrowseAll={() => {
                    setPath("domain");
                    setDomain("");
                    setMetric("");
                    clearSelection();
                    setStep("family");
                  }}
                  onQuickSelectFamily={(familyId) => {
                    setPath("domain");
                    setDomain("");
                    setMetric("");
                    clearSelection();
                    setSelectedFamilyId(familyId);
                    setStep("level");
                  }}
                />
              ) : null}

              {step === "family" ? (
                <section className="space-y-4">
                  <h3 className="font-semibold">
                    {domain === UNION_LAW_DOMAIN
                      ? UNION_LAW_DOMAIN
                      : domain === CONSTITUTIONAL_REFORM_DOMAIN
                        ? CONSTITUTIONAL_REFORM_DOMAIN
                        : domain === UPPER_CHAMBER_REFORM_DOMAIN
                          ? UPPER_CHAMBER_REFORM_DOMAIN
                          : domain === STIMULUS_CHECKS_DOMAIN
                            ? STIMULUS_CHECKS_DOMAIN
                            : "Choose a law family"}
                  </h3>
                  {path === "domain" && domain === UNION_LAW_DOMAIN && canOfferUnionLaw ? (
                    <GuidedUnionLawEditor
                      initial={unionLaw?.provision}
                      onAdd={(provision) => {
                        setDraft([{ kind: "union_law", provision }]);
                        setStep("overview");
                      }}
                    />
                  ) : path === "domain" &&
                    domain === CONSTITUTIONAL_REFORM_DOMAIN &&
                    canOfferConstitutionalReform ? (
                    <GuidedConstitutionalReformEditor
                      initial={constitutionalReform?.provision}
                      onAdd={(provision) => {
                        setDraft([{ kind: "constitutional_reform", provision }]);
                        setStep("overview");
                      }}
                    />
                  ) : path === "domain" &&
                    domain === UPPER_CHAMBER_REFORM_DOMAIN &&
                    canOfferUpperChamberReform ? (
                    <GuidedUpperChamberReformEditor
                      initial={upperChamberReform?.provision}
                      onAdd={(provision) => {
                        setDraft([{ kind: "upper_chamber_reform", provision }]);
                        setStep("overview");
                      }}
                    />
                  ) : path === "domain" &&
                    domain === STIMULUS_CHECKS_DOMAIN &&
                    canOfferStimulusChecks ? (
                    <GuidedStimulusChecksEditor
                      initial={stimulusChecks?.provision}
                      gdpLocal={catalog?.nationalGdpLocal}
                      currencyCode={countryCurrencyCode}
                      onAdd={addStimulusChecksToDraft}
                    />
                  ) : path === "domain" && domain === TRADE_DOMAIN && canOfferTrade ? (
                    <div className="space-y-4">
                      <div
                        role="group"
                        aria-label="Trade restriction type"
                        className="flex flex-wrap gap-2"
                      >
                        <button
                          type="button"
                          aria-pressed={tradeMode === "embargo"}
                          onClick={() => setTradeMode("embargo")}
                          className="rounded-lg border border-card-border px-4 py-2 text-body aria-pressed:border-primary"
                        >
                          Embargoes
                        </button>
                        {canOfferTariffs && (
                          <button
                            type="button"
                            aria-pressed={tradeMode === "tariff"}
                            onClick={() => setTradeMode("tariff")}
                            className="rounded-lg border border-card-border px-4 py-2 text-body aria-pressed:border-primary"
                          >
                            Tariffs
                          </button>
                        )}
                        <button
                          type="button"
                          aria-pressed={tradeMode === "operating_limit"}
                          onClick={() => setTradeMode("operating_limit")}
                          className="rounded-lg border border-card-border px-4 py-2 text-body aria-pressed:border-primary"
                        >
                          Corporate operating limit
                        </button>
                      </div>
                      {tradeMode === "operating_limit" ? (
                        <CorporateOperatingLimitEditor
                          countryId={countryId}
                          value={operatingLimit}
                          onChange={setOperatingLimit}
                        />
                      ) : canOfferTariffs && tradeMode === "tariff" ? (
                        <TariffProvisionEditor
                          value={tariffRows}
                          onChange={setTariffRows}
                          countryId={countryId}
                          enabledCountryIds={enabledCountryIds}
                        />
                      ) : (
                        <EmbargoProvisionEditor
                          value={embargoRows}
                          onChange={setEmbargoRows}
                          countryId={countryId}
                          enabledCountryIds={enabledCountryIds}
                        />
                      )}
                      <button
                        type="button"
                        className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground"
                        onClick={() => {
                          if (tradeMode === "operating_limit") {
                            if (!operatingLimit.company) {
                              showToast("Select a foreign company.", "error");
                              return;
                            }
                            if (draft.some((provision) => provision.kind !== "operating_limit")) {
                              showToast(
                                "File the operating limit as a standalone national trade bill.",
                                "error"
                              );
                              return;
                            }
                            setDraft([{ kind: "operating_limit", row: operatingLimit }]);
                            setStep("overview");
                            return;
                          }
                          if (canOfferTariffs && tradeMode === "tariff") {
                            addTariffsToDraft();
                            return;
                          }
                          const error = validateEmbargoRows(embargoRows);
                          if (error) {
                            showToast(error, "error");
                            return;
                          }
                          if (
                            embargoRows.length > MAX_PROVISIONS ||
                            embargoRows.some(
                              (r) =>
                                r.targetCountry === countryId ||
                                !enabledCountryIds.includes(r.targetCountry as CountryId)
                            )
                          ) {
                            showToast(
                              "Choose an enabled foreign country for each embargo.",
                              "error"
                            );
                            return;
                          }
                          if (draft.some((p) => p.kind !== "embargo")) {
                            showToast("Embargoes require a separate national Trade bill.", "error");
                            return;
                          }
                          setDraft(
                            embargoRows.map((row) => ({ kind: "embargo", row: { ...row } }))
                          );
                          setStep("overview");
                        }}
                      >
                        Add to draft bill
                      </button>
                    </div>
                  ) : path === "domain" && domain === SUBSIDIES_DOMAIN ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {SUBSIDY_ACTIONS.map((candidate) => (
                        <button
                          key={candidate.action}
                          type="button"
                          onClick={() => {
                            clearSelection();
                            setSubsidyAction(candidate.action);
                            setSubsidyScope("economy_wide");
                            setSubsidySector("");
                            setSubsidyDomesticOnly(false);
                            setStep("level");
                          }}
                          className="rounded-xl border border-card-border bg-background/40 p-4 text-left hover:border-primary"
                        >
                          <span className="font-medium">{candidate.title}</span>
                          <span className="mt-2 block text-body-sm text-muted">
                            {candidate.description}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : path === "domain" && domain === TAXES_DOMAIN ? (
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {availableTaxes.map((candidate) => (
                        <button
                          key={candidate.existingLegislationTypeId}
                          type="button"
                          onClick={() => {
                            clearSelection();
                            setSelectedTaxId(candidate.id);
                            const type = legacyTaxes.find(
                              (row) => row._id === candidate.existingLegislationTypeId
                            );
                            setTaxRate(type?.taxSliderEstimate?.currentRate ?? "");
                            setStep("level");
                          }}
                          className="rounded-xl border border-card-border bg-background/40 p-4 text-left hover:border-primary"
                        >
                          <span className="font-medium">{candidate.title}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <GuidedFamilyPicker
                      path={path}
                      domain={domain}
                      domains={domains}
                      allFamilies={catalog?.families ?? []}
                      matchingFamilies={matchingFamilies}
                      familySearch={familySearch}
                      setFamilySearch={setFamilySearch}
                      metricLabel={metric ? metricName(metric) : undefined}
                      onSelectDomain={(nextDomain) => {
                        clearSelection();
                        setDomain(nextDomain);
                      }}
                      onBrowseAllDomains={() => {
                        clearSelection();
                        setPath("domain");
                        setMetric("");
                        setDomain("");
                      }}
                      onSelectFamily={(familyId) => {
                        clearSelection();
                        setSelectedFamilyId(familyId);
                        setStep("level");
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (unionLaw) {
                        setStep("overview");
                      } else {
                        setDomain("");
                        setFamilySearch("");
                        setStep("starting");
                      }
                    }}
                    className="rounded-lg border border-card-border px-4 py-2 text-body"
                  >
                    Back
                  </button>
                </section>
              ) : null}

              {step === "level" && family ? (
                <section className="space-y-4">
                  <div>
                    <h3 className="font-semibold">{family.title}</h3>
                    <p className="mt-1 text-body text-muted" title={family.currentLawDescription}>
                      Current law: {family.currentLaw}. Already in force.
                    </p>
                    <p className="mt-2 text-body-sm text-muted">
                      Overseeing agency: {agencyName(family)}
                    </p>
                    <p
                      className="mt-1 text-body-sm text-muted"
                      title="Expected long-term direction compared with current law. Green is favorable; red is unfavorable."
                    >
                      Expected long-term effect
                    </p>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                    {family.options.map((candidate) => {
                      const current = candidate.option.choice === candidate.currentChoice;
                      const leverNotes = leverNotesFor(
                        family.familyId,
                        candidate.option.choice,
                        family.currentChoice,
                        family.overseeingSeatId
                      );
                      return (
                        <button
                          key={candidate.option.choice}
                          type="button"
                          disabled={current}
                          onClick={() => {
                            setSelectedChoice(candidate.option.choice);
                            setStep("review");
                          }}
                          className={`rounded-xl border p-4 text-left ${current ? "cursor-not-allowed border-card-border bg-background/20 opacity-60" : "border-card-border bg-background/40 hover:border-primary"}`}
                        >
                          <span className="text-body-sm font-semibold uppercase text-primary">
                            {candidate.option.choice === "leave_to_states"
                              ? leaveToRegionsLabel
                              : positionRungLabel(candidate.option.choice)}
                            {current ? " · already in force" : ""}
                          </span>
                          <span className="mt-1 block font-semibold">{candidate.title}</span>
                          <OptionLeanBadges
                            familyId={family.familyId}
                            choice={candidate.option.choice}
                            countryId={countryId}
                            className="mt-2"
                          />
                          <span className="mt-2 block text-body-sm text-muted">
                            {candidate.description}
                          </span>
                          <span className="mt-3 block border-t border-card-border pt-2 text-body-sm">
                            Allocation{" "}
                            {money(
                              current
                                ? candidate.currentAnnualAllocation
                                : candidate.option.annualAllocation,
                              countryCurrencyCode,
                              { signed: false }
                            )}
                          </span>
                          <span
                            className={`block text-body-sm font-medium ${changeClass(candidate.annualAllocationDelta, true)}`}
                          >
                            Budget change{" "}
                            {money(candidate.annualAllocationDelta, countryCurrencyCode, {
                              signed: true,
                            })}
                          </span>
                          {candidate.primaryMetricEffects.map((effect) => {
                            const indicator = metricEffectIndicator(
                              family,
                              candidate,
                              effect.metricId
                            );
                            const effectInfo = marginalMetricEffect(
                              family,
                              candidate,
                              effect.metricId
                            );
                            const ptsLabel = formatConditionPointsDelta(effectInfo.conditionPoints);
                            return (
                              <span
                                key={effect.metricId}
                                className={`block text-body-sm font-medium ${changeClass(effectInfo.rawDelta, false)}`}
                              >
                                {metricName(effect.metricId)}:{" "}
                                <span className={metricDirectionClass(indicator)}>{indicator}</span>
                                {ptsLabel && (
                                  <span className="ml-1 text-body-sm opacity-80">
                                    ({ptsLabel}
                                    {effectInfo.crowded ? ", crowded" : ""})
                                  </span>
                                )}
                              </span>
                            );
                          })}
                          {family.familyId === JOBS_LAW_FAMILY && (
                            <span className="mt-2 block text-body-sm text-muted">
                              {jobsLawNote(candidate.option.choice)}
                            </span>
                          )}
                          {leverNotes.length > 0 && (
                            <span className="mt-2.5 block space-y-1 border-t border-card-border/60 pt-2">
                              <span className="block text-body-sm font-medium text-foreground">
                                Direct effects
                              </span>
                              {leverNotes.map((note) => (
                                <span
                                  key={note}
                                  className="block rounded-md border border-card-border bg-card/70 px-2 py-1 text-body-sm text-foreground/85"
                                >
                                  {note}
                                </span>
                              ))}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-body-sm text-muted">
                    Measures close 4% of the gap per turn (about 2 real days for most of the
                    effect). Funded program laws take effect in the annual budget round.
                  </p>
                  <button
                    type="button"
                    onClick={() => setStep("family")}
                    className="rounded-lg border border-card-border px-4 py-2 text-body"
                  >
                    Back
                  </button>
                </section>
              ) : null}

              {step === "level" && tax && taxEstimate ? (
                <section className="space-y-5">
                  <div>
                    <h3 className="font-semibold">{tax.title}</h3>
                    <p className="mt-1 text-body text-muted">
                      Choose the exact statutory rate. The current rate cannot be proposed as a
                      change.
                    </p>
                  </div>
                  <div className="rounded-xl border border-card-border bg-background/40 p-5">
                    <input
                      type="range"
                      className="w-full"
                      min={taxEstimate.minRate}
                      max={taxEstimate.maxRate}
                      step={taxEstimate.step}
                      value={taxRate}
                      onChange={(event) => setTaxRate(Number(event.target.value))}
                    />
                    <div className="mt-3 flex items-center justify-between text-body">
                      <span>Current {taxEstimate.currentRate}%</span>
                      <label>
                        Proposed{" "}
                        <input
                          type="number"
                          className="ml-2 w-24 rounded border border-card-border bg-background px-2 py-1"
                          min={taxEstimate.minRate}
                          max={taxEstimate.maxRate}
                          step={taxEstimate.step}
                          value={taxRate}
                          onChange={(event) =>
                            setTaxRate(event.target.value === "" ? "" : Number(event.target.value))
                          }
                        />
                        %
                      </label>
                    </div>
                  </div>
                  {taxRate !== "" &&
                    Number.isFinite(taxRate) &&
                    taxRevenueDelta != null &&
                    taxRate !== taxEstimate.currentRate && (
                      <p
                        data-testid="tax-revenue-preview"
                        className={`text-body font-medium ${taxRevenueDelta > 0 ? "text-success" : "text-error"}`}
                      >
                        Projected annual revenue change: {taxRevenueDelta > 0 ? "+" : "-"}
                        {formatLocalAmount(Math.abs(taxRevenueDelta), countryCurrencyCode)}
                        /yr
                      </p>
                    )}
                  {taxRate !== "" && Number.isFinite(taxRate) && (
                    <TaxLeanBadges estimate={taxEstimate} rate={taxRate} countryId={countryId} />
                  )}
                  <LiveFiscalImpactPreviewPanel
                    preview={liveTaxStepPreview}
                    currencyCode={countryCurrencyCode}
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setStep("family")}
                      className="rounded-lg border border-card-border px-4 py-2 text-body"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={!taxRateValid || taxRate === taxEstimate.currentRate}
                      onClick={() => setStep("review")}
                      className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground disabled:bg-card-border disabled:text-muted"
                    >
                      Review
                    </button>
                  </div>
                </section>
              ) : null}

              {step === "level" && subsidyAction ? (
                <section className="space-y-5">
                  <div>
                    <h3 className="font-semibold">
                      {
                        SUBSIDY_ACTIONS.find((candidate) => candidate.action === subsidyAction)
                          ?.title
                      }
                    </h3>
                    <p className="mt-1 text-body text-muted">
                      {subsidyAction === "subsidy"
                        ? `Choose which companies qualify for the +${SUBSIDY_MARGIN_BONUS}% profit margin.`
                        : "Choose the subsidy to withdraw."}
                    </p>
                  </div>
                  <div className="space-y-3 rounded-xl border border-card-border bg-background/40 p-5">
                    <label className="block text-body text-muted">
                      Coverage
                      <select
                        value={subsidyScope}
                        onChange={(event) => {
                          setSubsidyScope(event.target.value as SubsidyScope);
                          setSubsidySector("");
                        }}
                        className="mt-2 w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body text-foreground"
                      >
                        <option value="economy_wide">Economy-wide</option>
                        <option value="sector">Specific sector</option>
                      </select>
                    </label>
                    {subsidyScope === "sector" ? (
                      <label className="block text-body text-muted">
                        Sector
                        <SubsidySectorSelect
                          value={subsidySector}
                          onChange={(value) => setSubsidySector(value as OperatingSectorType | "")}
                          placeholderLabel="Select a sector"
                          className="mt-2 w-full rounded-lg border border-card-border bg-background px-3 py-2.5 text-body text-foreground"
                        />
                      </label>
                    ) : null}
                    {subsidyAction === "subsidy" ? (
                      <label className="flex cursor-pointer items-center gap-2 text-body">
                        <input
                          type="checkbox"
                          checked={subsidyDomesticOnly}
                          onChange={(event) => setSubsidyDomesticOnly(event.target.checked)}
                          className="rounded"
                        />
                        <span>{domesticOnlyLabel}</span>
                      </label>
                    ) : null}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setStep("family")}
                      className="rounded-lg border border-card-border px-4 py-2 text-body"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={!subsidyValid}
                      onClick={() => setStep("review")}
                      className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground disabled:bg-card-border disabled:text-muted"
                    >
                      Review
                    </button>
                  </div>
                </section>
              ) : null}

              {step === "level" && !family && (!tax || !taxEstimate) && !subsidyAction ? (
                <section className="space-y-4">
                  <div
                    role="alert"
                    className="rounded-lg border border-error/40 bg-error/10 p-4 text-body text-error"
                  >
                    This policy level is unavailable. Return to the law list and choose another
                    provision.
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep("family")}
                    className="rounded-lg border border-card-border px-4 py-2 text-body"
                  >
                    Back
                  </button>
                </section>
              ) : null}

              {step === "review" ? (
                <section className="space-y-4">
                  <h3 className="font-semibold">Review provision</h3>
                  {family && option ? (
                    <div className="rounded-xl border border-card-border bg-background/40 p-5">
                      <p className="text-body-sm font-semibold uppercase text-primary">
                        Proposed policy
                      </p>
                      <h4 className="mt-1 font-semibold">{option.title}</h4>
                      <OptionLeanBadges
                        familyId={family.familyId}
                        choice={option.option.choice}
                        countryId={countryId}
                        className="mt-2"
                      />
                      <p className="mt-2 text-body text-muted">{option.description}</p>
                      <dl className="mt-4 grid gap-3 text-body sm:grid-cols-2">
                        <div>
                          <dt className="text-muted">Agency</dt>
                          <dd>{agencyName(family)}</dd>
                        </div>
                        <div>
                          <dt className="text-muted">Fixed annual allocation</dt>
                          <dd>
                            {money(option.option.annualAllocation, countryCurrencyCode, {
                              signed: false,
                            })}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted">Change from current law</dt>
                          <dd className={changeClass(option.annualAllocationDelta, true)}>
                            {money(option.annualAllocationDelta, countryCurrencyCode, {
                              signed: true,
                            })}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted">Forecast</dt>
                          <dd>Estimated impact</dd>
                        </div>
                      </dl>
                      <div className="mt-4 space-y-1">
                        <p
                          className="text-body-sm text-muted"
                          title="Expected long-term direction compared with current law. Green is favorable; red is unfavorable."
                        >
                          Expected long-term effect
                        </p>
                        {option.primaryMetricEffects.map((effect) => {
                          const indicator = metricEffectIndicator(family, option, effect.metricId);
                          const effectInfo = marginalMetricEffect(family, option, effect.metricId);
                          const ptsLabel = formatConditionPointsDelta(effectInfo.conditionPoints);
                          return (
                            <p
                              key={effect.metricId}
                              className={changeClass(effectInfo.rawDelta, false)}
                            >
                              {metricName(effect.metricId)}:{" "}
                              <span className={metricDirectionClass(indicator)}>{indicator}</span>
                              {ptsLabel && (
                                <span className="ml-1 text-body-sm opacity-80">
                                  ({ptsLabel}
                                  {effectInfo.crowded ? ", crowded" : ""})
                                </span>
                              )}
                            </p>
                          );
                        })}
                        <p className="pt-1 text-body-sm text-muted">
                          Measures close 4% of the gap per turn (about 2 real days for most of the
                          effect). Funded program laws take effect in the annual budget round.
                        </p>
                      </div>
                      {family.familyId === JOBS_LAW_FAMILY && (
                        <p className="mt-3 text-body-sm text-muted">
                          {jobsLawNote(option.option.choice)}
                        </p>
                      )}
                      {(() => {
                        const reviewLeverNotes = leverNotesFor(
                          family.familyId,
                          option.option.choice,
                          family.currentChoice,
                          family.overseeingSeatId
                        );
                        return reviewLeverNotes.length > 0 ? (
                          <div className="mt-4 space-y-1.5 border-t border-card-border/60 pt-3">
                            <p className="text-body-sm font-medium text-foreground">
                              Direct economic &amp; policy effects
                            </p>
                            <ul className="space-y-1">
                              {reviewLeverNotes.map((note) => (
                                <li
                                  key={note}
                                  className="rounded-md border border-card-border bg-card/70 px-2.5 py-1.5 text-body-sm text-foreground/85"
                                >
                                  {note}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null;
                      })()}
                    </div>
                  ) : subsidyAction && subsidyValid ? (
                    <div className="rounded-xl border border-card-border bg-background/40 p-5">
                      <h4 className="font-semibold">
                        {subsidyAction === "subsidy" ? "Grant subsidy" : "End subsidy"}:{" "}
                        {subsidyTargetLabel({
                          scopeType: subsidyScope,
                          targetSectorType: subsidySector,
                        })}
                      </h4>
                      <p className="mt-2 text-body text-muted">
                        {subsidyAction === "subsidy"
                          ? `Qualifying companies earn a +${SUBSIDY_MARGIN_BONUS}% profit margin.${subsidyDomesticOnly ? ` ${domesticOnlyLabel}.` : ""}`
                          : "Ends the matching active subsidy."}
                      </p>
                    </div>
                  ) : tax && taxEstimate && taxRateValid ? (
                    <div className="rounded-xl border border-card-border bg-background/40 p-5">
                      <h4 className="font-semibold">{tax.title}</h4>
                      <TaxLeanBadges
                        estimate={taxEstimate}
                        rate={Number(taxRate)}
                        countryId={countryId}
                        className="mt-2"
                      />
                      <p className="mt-2 text-body">
                        Current rate {taxEstimate.currentRate}% → proposed rate {taxRate}%
                      </p>
                      {taxRevenueDelta != null && taxRevenueDelta !== 0 ? (
                        <p
                          data-testid="tax-revenue-preview"
                          className={`mt-1 text-body font-medium ${taxRevenueDelta > 0 ? "text-success" : "text-error"}`}
                        >
                          Projected annual revenue change: {taxRevenueDelta > 0 ? "+" : "-"}
                          {formatLocalAmount(Math.abs(taxRevenueDelta), countryCurrencyCode)}
                          /yr
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setStep("level")}
                      className="rounded-lg border border-card-border px-4 py-2 text-body"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={
                        family && option
                          ? addLawToDraft
                          : subsidyAction
                            ? addSubsidyToDraft
                            : addTaxToDraft
                      }
                      className="rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground"
                    >
                      Add to draft bill
                    </button>
                  </div>
                </section>
              ) : null}

              {step === "overview" ? (
                <section className="space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-semibold">
                        {isCustomBill ? t("customBill") : "Bill overview"}
                      </h3>
                      <p className="text-body text-muted">
                        {isCustomBill
                          ? t("noEffects")
                          : "Review the draft or add another provision without retracing the previous steps."}
                      </p>
                    </div>
                    {isCustomBill ? (
                      <button
                        type="button"
                        onClick={beginAnother}
                        className="rounded-lg border border-card-border px-4 py-2 text-body"
                      >
                        {t("changeStartingPoint")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={draft.length >= MAX_PROVISIONS && !hasTariffDraft}
                        onClick={beginAnother}
                        className="rounded-lg border border-card-border px-4 py-2 text-body disabled:opacity-50"
                      >
                        {unionLaw
                          ? "Edit union-law provision"
                          : hasTariffDraft
                            ? "Edit tariff provisions"
                            : draft.some((provision) => provision.kind === "operating_limit")
                              ? "Edit corporate operating limit"
                              : "Add another provision"}
                      </button>
                    )}
                  </div>
                  <div className="space-y-2">
                    {draft.map((provision) => {
                      const key =
                        provision.kind === "tariff"
                          ? `tariff:${provision.row.scopeType}:${provision.row.targetSectorType ?? provision.row.targetOriginCountryId ?? ""}`
                          : provision.kind === "embargo"
                            ? `embargo:${provision.row.action}:${provision.row.targetCountry}:${provision.row.commodity}:${provision.row.direction}`
                            : provision.kind === "operating_limit"
                              ? "operating_limit"
                              : provision.kind === "law"
                                ? provision.family.familyId
                                : provision.kind === "subsidy"
                                  ? subsidyTargetKey(provision)
                                  : provision.kind === "union_law"
                                    ? "union_law"
                                    : provision.kind === "constitutional_reform"
                                      ? "constitutional_reform"
                                      : provision.kind === "upper_chamber_reform"
                                        ? "upper_chamber_reform"
                                        : provision.kind === "stimulus_checks"
                                          ? "stimulus_checks"
                                          : provision.tax.existingLegislationTypeId;
                      return (
                        <div
                          key={key}
                          className="flex items-start justify-between gap-3 rounded-xl border border-card-border bg-background/40 p-4"
                        >
                          <div>
                            {provision.kind === "law" && (
                              <OptionLeanBadges
                                familyId={provision.family.familyId}
                                choice={provision.option.option.choice}
                                countryId={countryId}
                              />
                            )}
                            <p className="font-medium">
                              {provision.kind === "tariff"
                                ? `${provision.row.rate}% tariff`
                                : provision.kind === "embargo"
                                  ? formatEmbargoProvisionLabel(embargoToPayload(provision.row))
                                      .summary
                                  : provision.kind === "operating_limit"
                                    ? `Limit ${provision.row.company?.name}`
                                    : provision.kind === "law"
                                      ? provision.option.title
                                      : provision.kind === "subsidy"
                                        ? `${provision.action === "subsidy" ? "Grant subsidy" : "End subsidy"}: ${subsidyTargetLabel(provision)}`
                                        : provision.kind === "union_law"
                                          ? unionLawLabel(provision.provision)
                                          : provision.kind === "constitutional_reform"
                                            ? constitutionalReformLabel(provision.provision)
                                            : provision.kind === "upper_chamber_reform"
                                              ? upperChamberReformLabel(provision.provision)
                                              : provision.kind === "stimulus_checks"
                                                ? stimulusChecksLabel(provision.provision)
                                                : `${provision.tax.title}: ${provision.rate}%`}
                            </p>
                            <p className="mt-1 text-body-sm text-muted">
                              {provision.kind === "tariff"
                                ? provision.row.targetSectorType
                                  ? OPERATING_SECTOR_TYPE_LABELS[provision.row.targetSectorType]
                                  : (provision.row.targetOriginCountryId ?? "All imports")
                                : provision.kind === "embargo"
                                  ? formatEmbargoProvisionLabel(embargoToPayload(provision.row))
                                      .description
                                  : provision.kind === "operating_limit"
                                    ? `${provision.row.sectorType ? OPERATING_SECTOR_TYPE_LABELS[provision.row.sectorType] : "All industries"} · ${CORPORATE_OPERATING_LIMIT_PERCENT}% capacity · ${CORPORATE_OPERATING_LIMIT_TURNS} turns`
                                    : provision.kind === "law"
                                      ? `${agencyName(provision.family)} · ${money(provision.option.option.annualAllocation, countryCurrencyCode, { signed: false })}${provision.family.primaryMetricIds.length > 0 ? ` · ${provision.family.primaryMetricIds.map(metricName).join(", ")}` : ""}`
                                      : provision.kind === "subsidy"
                                        ? provision.action === "subsidy"
                                          ? `+${SUBSIDY_MARGIN_BONUS}% profit margin${provision.domesticOnly ? ` · ${domesticOnlyLabel}` : ""}`
                                          : "Ends the matching active subsidy"
                                        : provision.kind === "union_law" ||
                                            provision.kind === "constitutional_reform"
                                          ? "Applies nationally if enacted."
                                          : provision.kind === "upper_chamber_reform"
                                            ? "Applies nationally once ratified by the regions."
                                            : provision.kind === "stimulus_checks"
                                              ? (() => {
                                                  const gdp = catalog?.nationalGdpLocal;
                                                  const ccy = countryCurrencyCode;
                                                  if (typeof gdp === "number" && gdp > 0) {
                                                    const total = Math.round(
                                                      gdp * (provision.provision.gdpPercent / 100)
                                                    );
                                                    const perTurn = Math.round(
                                                      total /
                                                        Math.max(
                                                          1,
                                                          provision.provision.durationTurns
                                                        )
                                                    );
                                                    return `Estimated one-time total ${formatLocalAmount(total, ccy)} (${formatLocalAmount(perTurn, ccy)}/turn). Paid from Treasury cash first; bonds cover shortfall. 12-turn cooldown after completion.`;
                                                  }
                                                  return "Paid from Treasury cash first each turn; shortfall covered by sovereign bonds. 12-turn cooldown after completion.";
                                                })()
                                              : `Current ${provision.currentRate}%`}
                            </p>
                            {provision.kind === "law" &&
                              provision.family.familyId === JOBS_LAW_FAMILY && (
                                <p className="mt-1 text-body-sm text-muted">
                                  {jobsLawNote(provision.option.option.choice)}
                                </p>
                              )}
                            {provision.kind === "law" &&
                              (() => {
                                const overviewLeverNotes = leverNotesFor(
                                  provision.family.familyId,
                                  provision.option.option.choice,
                                  provision.family.currentChoice,
                                  provision.family.overseeingSeatId
                                );
                                return overviewLeverNotes.length > 0 ? (
                                  <>
                                    {overviewLeverNotes.map((note) => (
                                      <p key={note} className="mt-1 text-body-sm text-muted">
                                        {note}
                                      </p>
                                    ))}
                                  </>
                                ) : null;
                              })()}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setDraft((current) =>
                                current.filter((candidate) => candidate !== provision)
                              )
                            }
                            className="text-body-sm text-error"
                          >
                            Remove
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  <LiveFiscalImpactPreviewPanel
                    preview={liveDraftFiscalPreview}
                    currencyCode={countryCurrencyCode}
                  />
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="text-body-sm text-muted">
                      Bill title
                      <input
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        maxLength={200}
                        className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
                      />
                    </label>
                    {chambers.length > 0 ? (
                      <label className="text-body-sm text-muted">
                        Originating chamber
                        <select
                          value={chamber}
                          onChange={(event) => setChamber(event.target.value)}
                          className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
                        >
                          {chambers.map((candidate) => (
                            <option key={candidate.value} value={candidate.value}>
                              {candidate.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <label className="block text-body-sm text-muted">
                    {isCustomBill ? t("messageBody") : "Summary"}
                    <textarea
                      value={summary}
                      onChange={(event) => setSummary(event.target.value)}
                      maxLength={bodyLimit}
                      rows={isCustomBill ? 10 : 3}
                      className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
                    />
                  </label>
                  {isCustomBill ? (
                    <p className="text-body-sm text-muted" aria-live="polite">
                      {t("characterCount", {
                        count: summary.length,
                        limit: CUSTOM_BILL_BODY_MAX_LENGTH,
                      })}
                    </p>
                  ) : (
                    <p className="text-body-sm text-muted" title={catalog?.balanceNotice}>
                      {catalog?.balanceNotice}
                    </p>
                  )}
                  {partyNppUsesStateStrength && (
                    <p className="text-body-sm text-muted">{t("statePartyBillCost")}</p>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        !canSubmit ||
                        (queue != null && !targetNppId) ||
                        bodyTooLong ||
                        (!isCustomBill && draft.length === 0) ||
                        !title.trim() ||
                        !summary.trim()
                      }
                      onClick={submit}
                      className="rounded-lg bg-primary px-5 py-2 text-body font-semibold text-primary-foreground disabled:bg-card-border disabled:text-muted"
                    >
                      {queue
                        ? submitting
                          ? "Queuing..."
                          : "Queue bill"
                        : submitting
                          ? "Proposing..."
                          : "Propose bill"}
                    </button>
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
