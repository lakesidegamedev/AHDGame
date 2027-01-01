"use client";
import type { ReactNode } from "react";
import type { ExpandMarketModalViewContext } from "./ExpandMarketModal";
import type { SuggestionMode, OwnershipFilter } from "./ExpandMarketModal";

import { InlineError } from "@/components/ui/InlineError";

import Link from "next/link";

import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporationsClient";

import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

import { type CountryId } from "@/lib/constants/countriesCore";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import FundedBuildDemand from "./FundedBuildDemand";
import { COMMODITY_LABELS } from "@/lib/constants/commoditiesCore";
import { limitingBuildOutput } from "@/lib/corporations/rules/buildDemandCapacity";
import { SECTOR_TYPE_MISMATCH_PENALTY } from "@/lib/corporations/specialization/rules";
import BuildMarketReadout from "./BuildMarketReadout";
import MarketStateSearch from "./MarketStateSearch";
import { CAPACITY_UNIT_LABEL, formatUnits, roomInPlantsLabel } from "./plantsPresentation";
import { formatCount } from "@/lib/ui/numbers";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";

export function renderExpandMarketModalView(context: ExpandMarketModalViewContext): ReactNode {
  const {
    ENTRY_BLOCK_LABEL,
    OWNERSHIP_OPTIONS,
    activeBlockMessage,
    activeDemandUnits,
    activeIndex,
    bestFitIndex,
    activeSuggestion,
    availableCountries,
    canEnterNow,
    clearCountryFilter,
    confirming,
    corpId,
    countryFilters,
    countrySharedDemand,
    dialogProps,
    directState,
    backToMarketList,
    selectDirectState,
    fetchedLiquidCapital,
    formatMarketAmount,
    formatTreasuryAmount,
    foundingBusy,
    foundingError,
    foundingQuote,
    strategyOptions,
    strategyQuote,
    strategyLoading,
    selectedStrategy,
    changeStrategy,
    handleFetchSuggestions,
    handleFoundFirstPlant,
    handleModeSwitch,
    handleOwnershipSwitch,
    loadingSuggestions,
    marketCurrencyTitle,
    onClose,
    orderedTypes,
    ownershipFilter,
    plantsMode,
    primaryType,
    resolveCountryName,
    roomFor,
    roomPlantsFigure,
    secondaryType,
    selectCountry,
    selectPlantSectorType,
    selectedFacilityAction,
    selectedType,
    setActiveIndex,
    setConfirming,
    setCountryFilters,
    setSelectedType,
    setStep,
    step,
    suggestionError,
    suggestionMode,
    suggestions,
    t,
    titleId,
    toggleCountry,
  } = context;
  const allFull = suggestions.every((s) => roomFor(s) === 0);
  const noFit =
    bestFitIndex < 0 &&
    suggestionMode === "unowned" &&
    suggestions.some((s) => canEnterNow(s) && !s.ownedSectorId);
  // Labour picture for the market under review (plants tier): the crew the
  // first facility wants, and the pool it hires from. Tightness above 1 means
  // employers in the state collectively want more workers than it has, so
  // jobs fill only partly no matter what a single plant pays.
  const labourInfo = activeSuggestion?.labour ?? null;
  const projectedStarterWorkers =
    strategyQuote?.starterWorkers ?? foundingQuote?.starterWorkers ?? null;
  const labourOversubscribed =
    labourInfo != null &&
    ((labourInfo.tightness != null && labourInfo.tightness > 1) ||
      (labourInfo.jobseekers != null &&
        projectedStarterWorkers != null &&
        labourInfo.jobseekers < projectedStarterWorkers));

  return (
    <div className="corporation-dialog" {...dialogProps} onClick={onClose}>
      <div
        className="relative flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-card-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-card-border px-4 py-3 sm:px-6 sm:py-4">
          <div>
            <h2 id={titleId} className="text-body-lg font-bold text-foreground">
              {plantsMode ? "Build a new sector" : "Expand into new market"}
            </h2>
            {step === "suggestions" && !plantsMode && (
              <button
                type="button"
                className="text-body-sm text-muted hover:text-foreground mt-0.5 transition-colors"
                onClick={() => setStep("selectType")}
              >
                Back to sector type selection
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full size-10 shrink-0 flex items-center justify-center text-muted hover:text-foreground hover:bg-card-elevated transition-colors text-body"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
          {/* Step 1: Select sector type */}
          {step === "selectType" && (
            <div className="space-y-4">
              <p className="text-body text-muted">
                {plantsMode
                  ? "Choose what you want to make. The next step shows which markets have demand nobody is meeting yet."
                  : "Choose the sector type to find the best split opportunities."}
              </p>

              <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                {orderedTypes.map((t) => {
                  const isPrimary = t === primaryType;
                  const isSecondary = t === secondaryType;
                  const isSelected = selectedType === t;

                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSelectedType(t)}
                      className={`w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-body text-left transition-colors border ${
                        isSelected
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-card-border bg-card-elevated/40 text-foreground hover:border-primary/40 hover:bg-primary/5"
                      }`}
                    >
                      <span className="font-medium">{OPERATING_SECTOR_TYPE_LABELS[t]}</span>
                      <span className="flex items-center gap-1.5 shrink-0 ml-2">
                        {isPrimary && (
                          <span className="rounded px-1.5 py-0.5 text-body-sm font-semibold bg-primary/20 text-primary">
                            Primary
                          </span>
                        )}
                        {isSecondary && (
                          <span className="rounded px-1.5 py-0.5 text-body-sm font-semibold bg-success/20 text-success">
                            Secondary
                          </span>
                        )}
                        {!isPrimary && !isSecondary && (
                          <span className="rounded px-1.5 py-0.5 text-body-sm font-medium bg-warning/10 text-warning">
                            {SECTOR_TYPE_MISMATCH_PENALTY}% revenue
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>

              <InlineError error={suggestionError} className="text-body text-error" />

              <button
                type="button"
                disabled={loadingSuggestions}
                onClick={() => {
                  setCountryFilters(new Set());
                  void handleFetchSuggestions(
                    selectedType,
                    suggestionMode,
                    new Set(),
                    ownershipFilter
                  );
                }}
                className="w-full rounded-lg bg-primary px-4 py-2.5 text-body font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border disabled:cursor-not-allowed transition-colors"
              >
                {loadingSuggestions
                  ? "Loading..."
                  : plantsMode
                    ? "Find untapped markets"
                    : "Find best opportunities"}
              </button>
            </div>
          )}

          {/* Step 2: Suggestions */}
          {step === "suggestions" && (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-body font-semibold text-foreground">
                    {plantsMode
                      ? confirming && activeSuggestion
                        ? `Review ${activeSuggestion.stateName}`
                        : "Choose a market"
                      : `${OPERATING_SECTOR_TYPE_LABELS[selectedType]} markets`}
                  </p>
                  <p className="mt-0.5 text-body-sm text-muted">
                    {plantsMode
                      ? `${OPERATING_SECTOR_TYPE_LABELS[selectedType]} sector · ${formatTreasuryAmount(fetchedLiquidCapital)} company cash`
                      : suggestionMode === "playerCorp"
                        ? "Sorted by competitor revenue"
                        : "Sorted by revenue capture"}
                  </p>
                </div>
                {plantsMode && (confirming || directState) && (
                  <button
                    type="button"
                    onClick={backToMarketList}
                    className="shrink-0 rounded-md border border-card-border px-2.5 py-1 text-body-sm font-medium text-muted transition-colors hover:text-foreground"
                  >
                    Back to markets
                  </button>
                )}
              </div>

              {suggestionError && (
                <p className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-body-sm text-error">
                  {suggestionError}
                </p>
              )}

              {/* Mode toggle */}
              <div
                className={`${plantsMode ? "hidden" : "flex"} rounded-lg border border-card-border overflow-hidden text-body-sm font-medium`}
              >
                <button
                  type="button"
                  onClick={() => suggestionMode !== "unowned" && handleModeSwitch("unowned")}
                  disabled={loadingSuggestions}
                  className={`flex-1 px-3 py-1.5 transition-colors ${
                    suggestionMode === "unowned"
                      ? "bg-primary text-primary-foreground"
                      : "bg-card-elevated/40 text-muted hover:text-foreground"
                  }`}
                >
                  Untapped markets
                </button>
                <button
                  type="button"
                  onClick={() => suggestionMode !== "playerCorp" && handleModeSwitch("playerCorp")}
                  disabled={loadingSuggestions}
                  className={`flex-1 px-3 py-1.5 transition-colors border-l border-card-border ${
                    suggestionMode === "playerCorp"
                      ? "bg-primary text-primary-foreground"
                      : "bg-card-elevated/40 text-muted hover:text-foreground"
                  }`}
                >
                  {loadingSuggestions && suggestionMode === "unowned"
                    ? "Loading..."
                    : "Player corp markets"}
                </button>
              </div>

              {/* Ownership filter — hide markets you already operate in, or show only those */}
              <div className={`${plantsMode ? "hidden" : "flex"} items-center gap-1.5 flex-wrap`}>
                <span className="text-body-sm font-medium text-muted">Show</span>
                {OWNERSHIP_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void handleOwnershipSwitch(opt.value)}
                    disabled={loadingSuggestions}
                    className={`rounded-md px-2.5 py-1 text-body-sm font-medium transition-colors border disabled:opacity-50 ${
                      ownershipFilter === opt.value
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-card-border text-muted hover:text-foreground hover:border-muted"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Available balance banner */}
              <div
                className={`${plantsMode ? "hidden" : "flex"} rounded-lg border border-card-border bg-card-elevated/30 px-3 py-2 items-center justify-between`}
              >
                <span className="text-body-sm text-muted">Company cash</span>
                <span className="text-body-sm font-bold text-foreground">
                  {formatTreasuryAmount(fetchedLiquidCapital)}
                </span>
              </div>

              {plantsMode && !confirming && <MarketStateSearch onSelect={selectDirectState} />}

              {plantsMode && !confirming && (
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-card-border bg-card-elevated/25 p-3">
                  <label className="col-span-2 space-y-1">
                    <span className="block text-body-sm font-medium text-muted">Sector type</span>
                    <select
                      value={selectedType}
                      onChange={(event) =>
                        selectPlantSectorType(event.target.value as OperatingSectorType)
                      }
                      className="w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground disabled:opacity-50"
                    >
                      {orderedTypes.map((t) => {
                        const suffix =
                          t === primaryType
                            ? " (primary)"
                            : t === secondaryType
                              ? " (secondary)"
                              : ` (${SECTOR_TYPE_MISMATCH_PENALTY}% revenue)`;
                        return (
                          <option key={t} value={t}>
                            {OPERATING_SECTOR_TYPE_LABELS[t]}
                            {suffix}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-body-sm font-medium text-muted">Rank by</span>
                    <select
                      value={suggestionMode}
                      disabled={loadingSuggestions}
                      onChange={(event) =>
                        void handleModeSwitch(event.target.value as SuggestionMode)
                      }
                      className="w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground disabled:opacity-50"
                    >
                      <option value="unowned">Unmet demand</option>
                      <option value="playerCorp">Largest established</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-body-sm font-medium text-muted">Show</span>
                    <select
                      value={ownershipFilter}
                      disabled={loadingSuggestions}
                      onChange={(event) =>
                        void handleOwnershipSwitch(event.target.value as OwnershipFilter)
                      }
                      className="w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground disabled:opacity-50"
                    >
                      <option value="unowned">New markets</option>
                      <option value="all">All markets</option>
                      <option value="owned">Already in</option>
                    </select>
                  </label>
                  {availableCountries.length > 1 && (
                    <label className="col-span-2 space-y-1">
                      <span className="block text-body-sm font-medium text-muted">Country</span>
                      <select
                        value={countryFilters.size === 1 ? [...countryFilters][0] : ""}
                        disabled={loadingSuggestions}
                        onChange={(event) => selectCountry(event.target.value)}
                        className="w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground disabled:opacity-50"
                      >
                        <option value="">All countries</option>
                        {availableCountries.map((country) => (
                          <option key={country.id} value={country.id}>
                            {country.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <p className="col-span-2 text-body-sm leading-snug text-muted">
                    {suggestionMode === "unowned"
                      ? countrySharedDemand
                        ? "This daily demand estimate is shared across reachable markets in the country. It is not a sales guarantee."
                        : "Ranks affordable markets by unmet demand for all outputs, then by lower entry cost. Demand shared across states can overlap."
                      : "Established markets are ranked by the current revenue of competing corporations."}
                  </p>
                </div>
              )}

              {loadingSuggestions ? (
                <div className="rounded-xl border border-card-border bg-card-elevated/30 p-6 text-center">
                  <p role="status" className="text-body text-muted">
                    {directState ? "Loading market details…" : "Checking demand and entry costs…"}
                  </p>
                </div>
              ) : suggestionError && suggestions.length === 0 ? null : suggestions.length === 0 ? (
                <div className="rounded-xl border border-card-border bg-card-elevated/30 p-6 text-center">
                  <p className="text-body text-muted">
                    {plantsMode
                      ? suggestionMode === "playerCorp"
                        ? "No established markets found for this sector type."
                        : // Never claim the world is served. This branch means no
                          // Distinct from no candidate rows at all; don't imply the board is closed.
                          "No markets found for this sector type yet."
                      : suggestionMode === "playerCorp"
                        ? "No player corporations found in this sector type."
                        : "No available markets found for this sector type."}
                  </p>
                </div>
              ) : (
                <>
                  {/* Country filter — multi-select; empty = all countries */}
                  <div
                    className={`${plantsMode ? "hidden" : "flex"} items-center gap-1.5 flex-wrap`}
                  >
                    <span className="text-body-sm font-medium text-muted">Country</span>
                    <button
                      type="button"
                      onClick={clearCountryFilter}
                      className={`rounded-md px-2.5 py-1 text-body-sm font-medium transition-colors border ${
                        countryFilters.size === 0
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-card-border text-muted hover:text-foreground hover:border-muted"
                      }`}
                    >
                      All
                    </button>
                    {availableCountries.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleCountry(c.id)}
                        className={`rounded-md px-2.5 py-1 text-body-sm font-medium transition-colors border ${
                          countryFilters.has(c.id)
                            ? "border-primary bg-primary/15 text-primary"
                            : "border-card-border text-muted hover:text-foreground hover:border-muted"
                        }`}
                      >
                        {c.name}
                      </button>
                    ))}
                  </div>

                  {plantsMode && !confirming && (
                    <div className="overflow-hidden rounded-lg border border-card-border">
                      {noFit && (
                        <p
                          role="status"
                          className="border-b border-card-border px-3 py-2 text-body-sm"
                        >
                          {allFull
                            ? `No market shown has enough unmet demand for everything a new ${facilitySingular(selectedType)} produces.`
                            : `No available market shown has enough confirmed demand for one ${facilitySingular(selectedType)}.`}{" "}
                          Choose a different sector or select a location to review it.
                        </p>
                      )}
                      <div
                        className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-b border-card-border bg-card-elevated/40 px-3 py-2 text-body font-semibold text-foreground ${allFull ? "" : "sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem]"}`}
                      >
                        <span>Market</span>
                        {!allFull && (
                          <span className="hidden text-right sm:block">
                            {suggestions.some((s) => s.buildDemand)
                              ? t("fundedAdvice.allOutputRoom")
                              : "Room to build"}
                          </span>
                        )}
                        <span className="text-right">Entry</span>
                      </div>
                      <ul className="list-none divide-y divide-card-border/40">
                        {suggestions.map((s, i) => {
                          const room = roomFor(s);
                          const sharedRoom =
                            (s.roomScope ?? null) === "country" || countrySharedDemand;
                          const showCountryEstimate =
                            !sharedRoom ||
                            suggestions.findIndex((row) => row.countryId === s.countryId) === i;
                          const countryName = resolveCountryName(s.countryId as CountryId);
                          const open = canEnterNow(s);
                          // Group header whenever the open / not-open run changes,
                          // so the list reads "Can enter now" then "Not available now".
                          const groupStarts =
                            suggestionMode === "unowned" &&
                            (i === 0 || canEnterNow(suggestions[i - 1]) !== open);
                          const blockLabel =
                            s.entry?.reason != null
                              ? ENTRY_BLOCK_LABEL[s.entry.reason]
                              : "Not enough cash";

                          return (
                            <li key={s.stateId}>
                              {groupStarts && (
                                <p className="border-b border-card-border/40 bg-card-elevated/20 px-3 py-1 text-body-sm font-semibold text-muted">
                                  {open
                                    ? noFit
                                      ? "Other locations"
                                      : "Can enter now"
                                    : "Not available now"}
                                </p>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveIndex(i);
                                  setConfirming(false);
                                }}
                                aria-pressed={activeIndex === i}
                                className={`grid w-full grid-cols-[minmax(0,1fr)_minmax(0,6rem)] items-start gap-x-2 gap-y-1 ${allFull ? "" : "sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6rem]"} sm:items-center px-3 py-2.5 text-left transition-colors ${
                                  activeIndex === i ? "bg-primary/10" : "hover:bg-card-elevated/50"
                                }`}
                              >
                                <span className="min-w-0">
                                  <span className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className={`break-words text-body-sm font-semibold ${activeIndex === i ? "text-primary" : "text-foreground"}`}
                                    >
                                      {s.stateName}
                                    </span>
                                    {i === bestFitIndex && (
                                      <span className="shrink-0 rounded bg-success/15 px-1 py-0.5 text-body-sm font-bold text-success">
                                        Best fit
                                      </span>
                                    )}
                                  </span>
                                  <span className="mt-0.5 block break-words text-body-sm text-muted">
                                    {countryName}
                                    {s.ownedSectorId
                                      ? " · You operate here"
                                      : s.competitors.length === 0
                                        ? " · No competitors"
                                        : ` · ${s.competitors.length} competitor${s.competitors.length === 1 ? "" : "s"}`}
                                  </span>
                                </span>
                                {!allFull && (
                                  <span className="col-span-2 min-w-0 break-words text-body-sm font-semibold tabular-nums text-foreground sm:col-span-1 sm:text-right">
                                    <span className="font-normal text-muted sm:hidden">
                                      Room for all outputs ·{" "}
                                    </span>
                                    <span
                                      title={
                                        showCountryEstimate
                                          ? `${formatUnits(room)} ${CAPACITY_UNIT_LABEL} of unmet demand`
                                          : undefined
                                      }
                                    >
                                      {showCountryEstimate
                                        ? roomPlantsFigure(
                                            room,
                                            selectedType,
                                            t("fundedAdvice.unknown")
                                          )
                                        : ""}
                                    </span>{" "}
                                    <span className="text-body-sm font-normal text-muted sm:block">
                                      {sharedRoom
                                        ? showCountryEstimate
                                          ? `new ${facilityPlural(selectedType)}, shared across ${countryName}`
                                          : "shared above"
                                        : `new ${facilityPlural(selectedType)}`}
                                    </span>
                                  </span>
                                )}
                                <span
                                  className={`col-start-2 row-start-1 break-words text-right text-body-sm tabular-nums ${allFull ? "" : "sm:col-start-3"} ${open ? "text-foreground" : "text-error"}`}
                                >
                                  {s.foundingTotalAnchor != null
                                    ? formatTreasuryAmount(s.foundingTotalAnchor)
                                    : "Not quoted"}
                                  {!open && (
                                    <span className="block text-body-sm font-normal">
                                      {blockLabel}
                                    </span>
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {plantsMode && !confirming && activeSuggestion && (
                    <div className="sticky bottom-0 -mx-4 border-t border-card-border bg-card px-4 pb-1 pt-3 sm:-mx-6 sm:px-6">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="truncate text-body-sm font-semibold text-foreground">
                            {activeSuggestion.stateName}
                          </p>
                          <p className="text-body-sm text-muted">
                            {activeSuggestion.buildDemand
                              ? t("fundedAdvice.allOutputRoom")
                              : "Room to build"}
                            :{" "}
                            {activeDemandUnits == null
                              ? t("fundedAdvice.unknown")
                              : roomInPlantsLabel(activeDemandUnits, { sectorType: selectedType })}
                            {" · "}
                            {activeSuggestion.foundingTotalAnchor != null
                              ? formatTreasuryAmount(activeSuggestion.foundingTotalAnchor)
                              : "Price unavailable"}
                          </p>
                          {activeBlockMessage && !activeSuggestion.ownedSectorId && (
                            <p className="text-body-sm text-error">{activeBlockMessage}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfirming(true)}
                          className="shrink-0 rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                        >
                          Review {facilitySingular(selectedType)}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Toggle tabs */}
                  <div className={`${plantsMode ? "hidden" : "flex"} gap-1.5 flex-wrap`}>
                    {suggestions.map((s, i) => (
                      <button
                        key={s.stateId}
                        type="button"
                        onClick={() => setActiveIndex(i)}
                        className={`rounded-md px-2.5 py-1 text-body-sm font-medium transition-colors border ${
                          activeIndex === i
                            ? "border-primary bg-primary/15 text-primary"
                            : "border-card-border text-muted hover:text-foreground hover:border-muted"
                        } ${!s.canAfford ? "opacity-50" : ""}`}
                        title={!s.canAfford ? "Insufficient capital" : s.stateName}
                      >
                        {i + 1}. {s.stateName}
                        {!s.canAfford && " *"}
                      </button>
                    ))}
                  </div>

                  {activeSuggestion && (!plantsMode || confirming) && (
                    <div className="rounded-xl border border-card-border bg-card-elevated/30 p-4 space-y-3">
                      {/* State header */}
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-foreground text-body">
                            {activeSuggestion.stateName}
                          </p>
                          <p className="text-body-sm text-muted mt-0.5">
                            {OPERATING_SECTOR_TYPE_LABELS[selectedType]}
                          </p>
                        </div>
                        {activeSuggestion.ownedSectorId ? (
                          <span className="shrink-0 rounded px-2 py-0.5 text-body-sm font-semibold bg-success/15 text-success border border-success/20">
                            You operate here
                          </span>
                        ) : (
                          <span className="shrink-0 rounded px-2 py-0.5 text-body-sm font-medium bg-muted/10 text-muted border border-card-border">
                            Not entered
                          </span>
                        )}
                      </div>

                      {!selectedStrategy &&
                        (activeSuggestion.buildDemand?.length && foundingQuote?.starterUnits ? (
                          <BuildMarketReadout
                            rows={activeSuggestion.buildDemand}
                            unitsPerFacility={foundingQuote.starterUnits}
                            site={facilitySingular(selectedType)}
                            sites={facilityPlural(selectedType)}
                          />
                        ) : (
                          <FundedBuildDemand
                            rows={activeSuggestion.buildDemand}
                            unitsPerFacility={foundingQuote?.starterUnits}
                          />
                        ))}
                      {/* Stats row — plants */}
                      {plantsMode && foundingQuote && !selectedStrategy && (
                        <div className="grid grid-cols-3 gap-2">
                          <div className="rounded-lg bg-background/60 px-3 py-2 text-center">
                            <p
                              className="text-body-sm font-medium text-muted"
                              title="What buyers want and are not getting, less plants already under construction. The same figure the state market page shows. It does not limit what you can build."
                            >
                              {suggestions.some((s) => s.buildDemand)
                                ? t("fundedAdvice.allOutputRoom")
                                : "Room to build"}
                            </p>
                            <p
                              className="text-body font-bold text-foreground tabular-nums"
                              title={`${formatUnits(activeDemandUnits)} ${CAPACITY_UNIT_LABEL} of unmet demand`}
                            >
                              {roomPlantsFigure(
                                activeDemandUnits,
                                selectedType,
                                t("fundedAdvice.unknown")
                              )}
                            </p>
                            <p className="text-body-sm text-muted">
                              {activeSuggestion.roomScope === "country" || countrySharedDemand
                                ? `new ${facilityPlural(selectedType)}, shared across the country`
                                : `new ${facilityPlural(selectedType)}`}
                            </p>
                          </div>
                          <div className="rounded-lg bg-background/60 px-3 py-2 text-center">
                            <p className="text-body-sm font-medium text-muted">
                              Your first {facilitySingular(selectedType)}
                            </p>
                            <p className="text-body font-bold text-success tabular-nums">1</p>
                            <p
                              className="text-body-sm text-muted"
                              title={`${formatUnits(foundingQuote.starterUnits)} ${CAPACITY_UNIT_LABEL} at full run`}
                            >
                              {facilitySingular(selectedType)}
                            </p>
                          </div>
                          <div className="rounded-lg bg-background/60 px-3 py-2 text-center">
                            <p className="text-body-sm font-medium text-muted">Comes online</p>
                            <p className="text-body font-bold text-foreground tabular-nums">
                              {foundingQuote.foundingBuildTurns}
                            </p>
                            <p className="text-body-sm text-muted">
                              turn{foundingQuote.foundingBuildTurns === 1 ? "" : "s"}
                            </p>
                          </div>
                        </div>
                      )}

                      {/* Jobs and workers, plants: the crew the first facility
                          wants and the state pool it hires from. */}
                      {plantsMode && (labourInfo != null || projectedStarterWorkers != null) && (
                        <div className="rounded-lg bg-background/60 px-3 py-2.5 space-y-1.5">
                          <p className="text-body-sm font-medium text-muted">
                            {t("expandLabour.title")}
                          </p>
                          <dl className="space-y-1 tabular-nums">
                            <div className="flex items-baseline justify-between gap-3">
                              <dt
                                className="text-body-sm text-muted"
                                title={t("expandLabour.jobsHint", {
                                  site: facilitySingular(selectedType),
                                })}
                              >
                                {t("expandLabour.jobsLabel")}
                              </dt>
                              <dd className="text-body font-bold text-foreground">
                                {projectedStarterWorkers != null
                                  ? formatCount(projectedStarterWorkers)
                                  : t("fundedAdvice.unknown")}
                              </dd>
                            </div>
                            <div className="flex items-baseline justify-between gap-3">
                              <dt
                                className="text-body-sm text-muted"
                                title={t("expandLabour.jobseekersHint")}
                              >
                                {t("expandLabour.jobseekersLabel", {
                                  state: activeSuggestion.stateName,
                                })}
                              </dt>
                              <dd className="text-body font-bold text-foreground">
                                {labourInfo?.jobseekers != null
                                  ? formatUnits(labourInfo.jobseekers)
                                  : t("fundedAdvice.unknown")}
                              </dd>
                            </div>
                            {labourInfo?.labourDemand != null && (
                              <div className="flex items-baseline justify-between gap-3">
                                <dt
                                  className="text-body-sm text-muted"
                                  title={t("expandLabour.demandHint")}
                                >
                                  {t("expandLabour.demandLabel", {
                                    state: activeSuggestion.stateName,
                                  })}
                                </dt>
                                <dd className="text-body font-bold text-foreground">
                                  {formatUnits(labourInfo.labourDemand)}
                                </dd>
                              </div>
                            )}
                          </dl>
                          {labourInfo != null &&
                            (labourInfo.jobseekers != null || labourInfo.tightness != null) &&
                            (labourOversubscribed
                              ? t("expandLabour.tight", {
                                  state: activeSuggestion.stateName,
                                })
                              : t("expandLabour.slack", {
                                  state: activeSuggestion.stateName,
                                  site: facilitySingular(selectedType),
                                }))}
                        </div>
                      )}

                      {/* Player corp mode: total competitor revenue */}
                      {suggestionMode === "playerCorp" &&
                        activeSuggestion.totalCompetitorRevenue > 0 && (
                          <div className="rounded-lg bg-background/60 px-3 py-2 flex items-center justify-between">
                            <span
                              className="text-body-sm font-medium text-muted"
                              title={marketCurrencyTitle}
                            >
                              Total competitor revenue
                            </span>
                            <span className="text-body font-bold text-foreground">
                              {formatMarketAmount(
                                Math.round(activeSuggestion.totalCompetitorRevenue / 24)
                              )}
                              /turn
                            </span>
                          </div>
                        )}

                      {/* Competitors */}
                      {activeSuggestion.competitors.length > 0 && (
                        <div>
                          <p className="text-body-sm font-medium text-muted mb-1.5">
                            Competing in this market
                          </p>
                          <div className="space-y-1">
                            {activeSuggestion.competitors.map((c) => (
                              <div
                                key={c.corpId}
                                className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 bg-background/40"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <CorporationLogo
                                    logoUrl={c.logoUrl}
                                    name={c.name}
                                    size="h-6 w-6"
                                  />
                                  <Link
                                    href={
                                      c.sequentialId != null
                                        ? `/corporation/${c.sequentialId}`
                                        : `/corporation/${c.corpId}`
                                    }
                                    onClick={onClose}
                                    className="text-body-sm font-medium text-foreground hover:text-primary transition-colors truncate"
                                  >
                                    {c.name}
                                  </Link>
                                </div>
                                <span className="text-body-sm text-muted shrink-0">
                                  {formatMarketAmount(Math.round(c.revenue / 24))}/turn
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {activeSuggestion.competitors.length === 0 && (
                        <p className="text-body-sm text-success">
                          {t("fundedAdvice.noLocalCompetitors")}
                        </p>
                      )}

                      {/* CTA — plants: quote the charge, then send them to build */}
                      {plantsMode && foundingQuote && (
                        <div className="pt-1">
                          {activeSuggestion.ownedSectorId ? (
                            <Link
                              href={`/corporation/${corpId}/sector/${activeSuggestion.ownedSectorId}?build=1`}
                              onClick={onClose}
                              className="block w-full rounded-lg border border-primary/30 bg-primary/10 px-4 py-2 text-center text-body font-medium text-primary hover:bg-primary/20 transition-colors"
                            >
                              You already have {facilityPlural(selectedType)} here. Build more
                              capacity.
                            </Link>
                          ) : (
                            <div className="space-y-2 rounded-lg border border-card-border bg-background/60 p-3">
                              <p className="text-body-sm font-semibold text-foreground">
                                {selectedFacilityAction} your first {facilitySingular(selectedType)}{" "}
                                in {activeSuggestion.stateName}
                              </p>
                              <label className="flex flex-col gap-1 text-body-sm">
                                Operating strategy
                                <select
                                  value={selectedStrategy}
                                  onChange={(event) => changeStrategy(event.target.value)}
                                  className="rounded border border-card-border bg-card px-2 py-1"
                                >
                                  <option value="">Default strategy</option>
                                  {strategyOptions.map((option) => (
                                    <option
                                      key={option.id}
                                      value={option.id}
                                      disabled={option.locked}
                                    >
                                      {option.name}
                                      {option.locked ? ` (${option.reason ?? "Unavailable"})` : ""}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {selectedStrategy && (
                                <p className="text-body-sm text-muted">
                                  {
                                    strategyOptions.find((option) => option.id === selectedStrategy)
                                      ?.description
                                  }{" "}
                                  Market comparisons above use the default strategy.
                                </p>
                              )}
                              <div className="space-y-0.5 text-body-sm text-muted">
                                <div className="flex justify-between gap-3">
                                  <span>Entry fee (land, permits, licences)</span>
                                  <span className="tabular-nums">
                                    {strategyQuote
                                      ? formatTreasuryAmount(strategyQuote.entryFeeLocal)
                                      : "Loading quote"}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-3">
                                  <span>First {facilitySingular(selectedType)}</span>
                                  <span className="tabular-nums">
                                    {strategyQuote
                                      ? formatTreasuryAmount(strategyQuote.starterBuildLocal)
                                      : "Loading quote"}
                                  </span>
                                </div>
                                {(strategyQuote?.fxSpreadLocal ?? 0) > 0 && (
                                  <div className="flex justify-between gap-3">
                                    <span>Currency conversion fee</span>
                                    <span>
                                      {formatTreasuryAmount(strategyQuote!.fxSpreadLocal)}
                                    </span>
                                  </div>
                                )}
                                <div className="flex justify-between gap-3 border-t border-card-border pt-0.5 font-semibold text-foreground">
                                  <span>You pay now</span>
                                  <span className="tabular-nums">
                                    {strategyQuote
                                      ? formatTreasuryAmount(strategyQuote.totalCostLocal)
                                      : "Loading quote"}
                                  </span>
                                </div>
                                <div className="flex justify-between gap-3">
                                  <span>Delivery</span>
                                  <span className="tabular-nums">
                                    {strategyQuote
                                      ? `${strategyQuote.buildTurns} turns`
                                      : "Loading quote"}
                                  </span>
                                </div>
                              </div>

                              {/* The same demand check the build dialog runs:
                                  is there unmet demand for what this plant will
                                  make? A plant larger than the untapped demand
                                  is not blocked — you can take sales off the
                                  incumbents — but it will run at a low fill
                                  rate while you do, and that is the single most
                                  common way a new corp loses money quietly. */}
                              {!selectedStrategy &&
                                (() => {
                                  const headroom = activeDemandUnits ?? 0;
                                  const enough = headroom >= foundingQuote.starterUnits;
                                  const limitingOutput = activeSuggestion.buildDemand
                                    ? limitingBuildOutput(activeSuggestion.buildDemand)
                                    : null;
                                  return (
                                    <p
                                      className={`rounded-md border px-2 py-1.5 text-body-sm leading-snug ${
                                        enough
                                          ? "border-success/30 bg-success/10 text-success"
                                          : "border-warning/30 bg-warning/10 text-warning"
                                      }`}
                                    >
                                      {activeSuggestion.buildDemand && activeDemandUnits == null
                                        ? t("fundedAdvice.someUnknown")
                                        : enough
                                          ? t(
                                              activeSuggestion.buildDemand
                                                ? "fundedAdvice.foundingRoom"
                                                : "foundingShareRoom",
                                              {
                                                state: activeSuggestion.stateName,
                                                plants: roomInPlantsLabel(headroom, {
                                                  sectorType: selectedType,
                                                }),
                                              }
                                            )
                                          : t(
                                              activeSuggestion.buildDemand
                                                ? headroom <= 0
                                                  ? "fundedAdvice.foundingNoFullMix"
                                                  : "fundedAdvice.foundingLimited"
                                                : "foundingShareLimited",
                                              {
                                                state: activeSuggestion.stateName,
                                                plants: roomInPlantsLabel(headroom, {
                                                  sectorType: selectedType,
                                                }),
                                              }
                                            )}
                                      {!enough && limitingOutput && (
                                        <>
                                          {" "}
                                          {t("fundedAdvice.limitingProduct", {
                                            product: COMMODITY_LABELS[limitingOutput.commodity],
                                          })}
                                        </>
                                      )}
                                    </p>
                                  );
                                })()}

                              <div className="rounded-md border border-warning/30 bg-warning/10 p-3 text-body-sm">
                                <p className="font-semibold text-warning">{t("buildRiskTitle")}</p>
                                <p className="mt-1 text-muted">{t("buildRisk")}</p>
                              </div>

                              {strategyQuote && !strategyQuote.affordable && (
                                <p className="text-body-sm text-error">
                                  Not enough corporate cash for this plant.
                                </p>
                              )}
                              {activeBlockMessage &&
                                activeSuggestion.entry?.reason !== "insufficient_capital" && (
                                  <p className="rounded-md border border-error/30 bg-error/10 px-2 py-1.5 text-body-sm text-error">
                                    {activeBlockMessage}
                                  </p>
                                )}

                              {foundingError && (
                                <p className="rounded-md border border-error/30 bg-error/10 px-2 py-1.5 text-body-sm text-error">
                                  {foundingError}
                                </p>
                              )}

                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => setConfirming(false)}
                                  className="flex-1 rounded-lg border border-card-border px-3 py-2 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated"
                                >
                                  Back
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleFoundFirstPlant()}
                                  disabled={
                                    foundingBusy ||
                                    strategyLoading ||
                                    !strategyQuote?.affordable ||
                                    Boolean(
                                      activeBlockMessage &&
                                      activeSuggestion.entry?.reason !== "insufficient_capital"
                                    )
                                  }
                                  className={`flex-1 rounded-lg px-3 py-2 text-center text-body-sm font-semibold text-white transition-colors ${
                                    strategyQuote?.affordable
                                      ? "bg-primary hover:bg-primary/90"
                                      : "bg-primary/40"
                                  } disabled:cursor-not-allowed`}
                                >
                                  {foundingBusy ? "Starting..." : `${selectedFacilityAction} it`}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
