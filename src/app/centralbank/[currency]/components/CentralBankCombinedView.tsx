"use client";

import { useEffect } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
import { EconomicTrendsChart } from "@/components/charts/EconomicTrendsChart";
import type { BankData } from "./centralBankTypes";
import { CentralBankSection } from "./CentralBankSection";
import { ChairCard } from "./ChairCard";
import { DismissChairPanel } from "./DismissChairPanel";
import { PrimeRateCard } from "./PrimeRateCard";
import { PolicyTargetGuidancePanel } from "./PolicyTargetGuidancePanel";
import { NominationsPanel } from "./NominationsPanel";
import { LobbyingPanel } from "./LobbyingPanel";
import { RateCorridor } from "./RateCorridor";
import { ConsumerExpectationsOutlookPanel } from "./ConsumerExpectationsOutlookPanel";
import { InflationBreakdownPanel } from "./InflationBreakdownTooltip";
import { CreditRatingScaleSection } from "./CreditRatingScaleSection";
import { FomcCommitteeTab } from "./FomcCommitteeTab";
import { CentralBankMoneySupplyTab } from "./CentralBankMoneySupplyTab";
import { CentralBankFxBalanceTab } from "./CentralBankFxBalanceTab";
import { CentralBankSupervisionTab } from "./CentralBankSupervisionTab";

interface CombinedBandHeaderProps {
  title: string;
  description: string;
}

function CombinedBandHeader({ title, description }: CombinedBandHeaderProps) {
  return (
    <div className="mb-5 space-y-1">
      <h2 className="text-heading font-semibold text-foreground">{title}</h2>
      <p className="text-body-sm text-muted">{description}</p>
    </div>
  );
}

export interface CentralBankCombinedViewProps {
  countryId: CountryId;
  currency: CurrencyCode;
  bankApiBasePath: string;
  data: BankData;
  executiveLabel: string;
  primeRate: number;
  inflation: number;
  latestGdp: number;
  isForexActive: boolean;
  hasFxOrBalance: boolean;
  hasCommitteeTab: boolean;
  committeeLabel: string;
  isPolicyChair: boolean;
  policyChairLocked: boolean;
  canEditPolicyTools: boolean;
  regimeV2Enabled: boolean;
  consumerExpectationsEnabled: boolean;
  initialSectionId?: string | null;
  onChanged: () => void;
}

export function CentralBankCombinedView({
  countryId,
  currency,
  bankApiBasePath,
  data,
  executiveLabel,
  primeRate,
  inflation,
  latestGdp,
  isForexActive,
  hasFxOrBalance,
  hasCommitteeTab,
  committeeLabel,
  isPolicyChair,
  policyChairLocked,
  canEditPolicyTools,
  regimeV2Enabled,
  consumerExpectationsEnabled,
  initialSectionId,
  onChanged,
}: CentralBankCombinedViewProps) {
  useEffect(() => {
    if (!initialSectionId) return;
    const target = document.getElementById(initialSectionId);
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [initialSectionId]);

  const jumpLinks: Array<{ id: string; label: string }> = [
    {
      id: "cb-section-policy",
      label: hasCommitteeTab ? `Policy & ${committeeLabel}` : "Policy & mandate",
    },
    ...(data.moneySupply ? [{ id: "cb-section-money", label: "Money & liquidity" }] : []),
    ...(hasFxOrBalance ? [{ id: "cb-section-fx", label: "FX & balance sheet" }] : []),
    { id: "cb-section-supervision", label: "Supervision" },
    { id: "cb-section-macro", label: "Macro & inflation" },
  ];

  const scrollToPolicy = () => {
    const target = document.getElementById("cb-section-policy");
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-10 px-4 sm:px-6" data-testid="central-bank-combined">
      {/* Quick-jump navigation across all policy desks on one page */}
      <nav
        aria-label="Jump to central bank section"
        className="flex flex-wrap items-center gap-2 rounded-lg border border-card-border bg-card-elevated/40 px-3 py-2"
      >
        <span className="mr-1 text-body-sm font-medium text-muted">Jump to:</span>
        {jumpLinks.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="rounded-md border border-card-border bg-background/70 px-2.5 py-1 text-body-sm font-medium text-muted transition-colors hover:border-primary/40 hover:text-foreground"
          >
            {section.label}
          </a>
        ))}
      </nav>

      {/* 1. Policy rate, committee voting, mandate & chair governance */}
      <section id="cb-section-policy" className="scroll-mt-6">
        <CombinedBandHeader
          title={
            hasCommitteeTab ? `Policy rate, ${committeeLabel} & mandate` : "Policy rate & mandate"
          }
          description="Set or vote on the prime rate, manage the inflation target and forward guidance, and review leadership."
        />
        <div className="grid min-w-0 items-start gap-x-8 gap-y-8 lg:grid-cols-12">
          <div className="min-w-0 space-y-8 lg:col-span-8">
            {!data.committeeSeated && (
              <PrimeRateCard
                primeRate={primeRate}
                isChair={isPolicyChair}
                chairControlsLocked={policyChairLocked}
                governmentControlled={data.governmentControlled ?? false}
                viewerSetsRate={data.viewerSetsRate ?? false}
                committeeSeated={false}
                committeeDead={data.committeeDead ?? false}
                onOpenCommittee={scrollToPolicy}
                inflationRate={data.rateInflation}
                expectedInflation={
                  data.consumerInflationExpectationsEnabled
                    ? (data.expectedInflation ?? null)
                    : null
                }
                targetInflation={data.rateTargetInflation}
                neutralPrimeRate={data.neutralPrimeRate}
                lastRateChangeTurn={data.lastRateChangeTurn}
                currentTurn={data.currentTurn}
                bankApiBasePath={bankApiBasePath}
                onChanged={onChanged}
                governanceEndpoint={
                  data.committeeDead ? `/api/country/${countryId.toLowerCase()}/fomc` : undefined
                }
              />
            )}

            {hasCommitteeTab ? (
              <FomcCommitteeTab countryId={countryId} />
            ) : (
              <RateCorridor
                interestRateHistory={data.interestRateHistory}
                inflationHistory={data.inflationHistory}
                primeRate={primeRate}
                currentInflation={inflation}
                expectedInflation={data.expectedInflation}
                neutralPrimeRate={data.neutralPrimeRate}
                isSharedPolicyArea={data.isSharedPolicyArea ?? false}
              />
            )}
          </div>

          <div className="min-w-0 space-y-8 lg:col-span-4">
            <CentralBankSection
              title="Mandate & forward guidance"
              meta="Inflation target and official policy stance communicated to markets."
            >
              <PolicyTargetGuidancePanel
                countryId={countryId}
                targetInflation={data.targetInflation ?? 2}
                eraTargetInflation={data.eraTargetInflation}
                neutralPrimeRate={data.neutralPrimeRate}
                policyTools={data.policyTools}
                canEdit={canEditPolicyTools}
                onChanged={onChanged}
              />
            </CentralBankSection>

            <ChairCard
              chairTitle={data.chairTitle}
              chair={data.chair}
              chairAppointedAt={data.chairAppointedAt}
              chairInfamy={data.chairInfamy}
              resolveStreak={data.resolveStreak}
              chairTermExpiresAtTurn={data.chairTermExpiresAtTurn}
              currentTurn={data.currentTurn}
              currentInflation={inflation}
              targetInflation={data.targetInflation}
              latestGdp={latestGdp}
              chairSelectionPending={data.chairSelectionPending}
              viewerIsChairNominee={data.viewerIsChairNominee ?? false}
              countryCode={data.countryId || countryId}
              chairMode={data.chairMode}
            />

            {data.isExecutive && data.chair && data.chairMode !== "npp" && (
              <DismissChairPanel
                chairTitle={data.chairTitle}
                chairName={data.chair.name}
                bankApiBasePath={bankApiBasePath}
                onChanged={onChanged}
              />
            )}

            {!isFedChairCountry(countryId) && (
              <NominationsPanel
                nominations={data.nominations}
                nominationWindowOpen={data.nominationWindowOpen}
                isExecutive={data.isExecutive}
                chairTermExpiresAtTurn={data.chairTermExpiresAtTurn}
                currentTurn={data.currentTurn}
                bankApiBasePath={bankApiBasePath}
                onChanged={onChanged}
                executiveLabel={executiveLabel}
              />
            )}
          </div>
        </div>
      </section>

      {/* 2. Money & liquidity (QE/QT, ON RRP, M2 reconciliation) */}
      {data.moneySupply && (
        <section id="cb-section-money" className="scroll-mt-6 border-t border-card-border pt-8">
          <CombinedBandHeader
            title="Money & liquidity"
            description="Open market bond operations (QE/QT), overnight reverse repo (ON RRP) sterilization, and M1/M2 composition."
          />
          <CentralBankMoneySupplyTab
            countryId={countryId}
            data={data.moneySupply}
            policyTools={data.policyTools}
            primeRate={primeRate}
            canOperate={canEditPolicyTools}
            onChanged={onChanged}
            embedded
            showAllSubViews
          />
        </section>
      )}

      {/* 3. FX intervention & central bank balance sheet */}
      {hasFxOrBalance && (
        <section id="cb-section-fx" className="scroll-mt-6 border-t border-card-border pt-8">
          <CombinedBandHeader
            title="FX & balance sheet"
            description="Currency regime, exchange-rate intervention bands, foreign reserve buffers, and central bank financials."
          />
          <CentralBankFxBalanceTab
            countryId={countryId}
            bankApiBasePath={bankApiBasePath}
            isForexActive={isForexActive}
            intervention={data.intervention ?? null}
            balanceSheet={data.balanceSheet ?? null}
            bankFinancials={data.bankFinancials ?? null}
            isPolicyChair={isPolicyChair}
            policyChairLocked={policyChairLocked}
            isChair={data.isChair === true}
            isAdmin={data.isAdmin === true}
            chairControlsLocked={data.chairControlsLocked === true}
            currentTurn={data.currentTurn ?? 0}
            onChanged={onChanged}
            embedded
            showAllSubViews
          />
        </section>
      )}

      {/* 4. Banking supervision, reserve requirement, standing facilities & safety net */}
      <section id="cb-section-supervision" className="scroll-mt-6 border-t border-card-border pt-8">
        <CombinedBandHeader
          title="Banking supervision & facilities"
          description="Chartered bank monitoring, reserve requirements, standing facilities (IORB, discount window, Reg Q), and deposit insurance."
        />
        <CentralBankSupervisionTab
          countryId={countryId}
          currency={currency}
          policyTools={data.policyTools}
          onChanged={onChanged}
          embedded
          showAllSubViews
        />
      </section>

      {/* 5. Macro trends, consumer expectations, inflation drivers & credit spreads */}
      <section id="cb-section-macro" className="scroll-mt-6 border-t border-card-border pt-8">
        <CombinedBandHeader
          title="Macro outlook & inflation drivers"
          description="Historical trends, consumer expectations forecast, signed CPI driver contributions, and private borrowing spreads."
        />
        <div className="grid min-w-0 items-start gap-x-8 gap-y-8 lg:grid-cols-12">
          <div className="min-w-0 space-y-8 lg:col-span-7">
            <CentralBankSection title="Economic trends">
              <EconomicTrendsChart
                interestRateHistory={data.interestRateHistory}
                inflationHistory={data.inflationHistory}
                expectedInflationHistory={data.expectedInflationHistory}
                gdpGrowthHistory={data.gdpGrowthHistory}
                savingsFlowHistory={data.savingsFlowHistory}
                forecastTrajectory={data.consumerExpectationsOutlook?.trajectory}
                targetInflation={data.targetInflation ?? 2}
              />
            </CentralBankSection>

            {data.consumerExpectationsOutlook && (
              <ConsumerExpectationsOutlookPanel
                outlook={data.consumerExpectationsOutlook}
                enabled={consumerExpectationsEnabled}
              />
            )}

            <CentralBankSection
              title="Inflation drivers"
              meta={
                regimeV2Enabled
                  ? "Inflation V2 regime active: physical shortages, unanchoring expectations, and convex monetary/FX pass-through reconciled to current CPI."
                  : "Signed contribution of every tracked inflation channel, reconciled to the current CPI."
              }
            >
              <InflationBreakdownPanel
                breakdown={data.inflationBreakdown}
                total={data.inflationBreakdownTotal ?? inflation}
                effectiveRate={data.effectiveRate}
                regimeV2Enabled={regimeV2Enabled}
              />
            </CentralBankSection>
          </div>

          <div className="min-w-0 space-y-8 lg:col-span-5">
            {hasCommitteeTab && (
              <RateCorridor
                interestRateHistory={data.interestRateHistory}
                inflationHistory={data.inflationHistory}
                primeRate={primeRate}
                currentInflation={inflation}
                expectedInflation={data.expectedInflation}
                neutralPrimeRate={data.neutralPrimeRate}
                isSharedPolicyArea={data.isSharedPolicyArea ?? false}
              />
            )}

            <CreditRatingScaleSection rateScale={data.rateScale} primeRate={primeRate} />

            {!isFedChairCountry(countryId) && (
              <LobbyingPanel
                lobbyingTotals={data.lobbyingTotals}
                nominations={data.nominations}
                nationalCurrency={data.nationalCurrency ?? "USD"}
                userLobbyLiquid={data.userLobbyLiquid ?? 0}
                userHomeCurrency={data.userHomeCurrency ?? "USD"}
                userHomeLiquid={data.userHomeLiquid ?? 0}
                countryId={countryId}
                bankApiBasePath={bankApiBasePath}
                onChanged={onChanged}
              />
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
