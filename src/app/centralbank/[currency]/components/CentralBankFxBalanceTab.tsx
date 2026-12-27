"use client";

import { useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import { formatNativeCurrency } from "./centralBankUtils";
import type { BalanceSheet, BankFinancials } from "./centralBankTypes";
import { CentralBankFigure } from "./CentralBankSection";
import { CurrencyRegimePanel } from "./CurrencyRegimePanel";
import { CentralBankInterventionTab, type InterventionData } from "./CentralBankInterventionTab";
import { CentralBankFinancialsTab } from "./CentralBankFinancialsTab";

type FxSubView = "fx-policy" | "balance-sheet";

export function CentralBankFxBalanceTab({
  countryId,
  bankApiBasePath,
  isForexActive,
  intervention,
  balanceSheet,
  bankFinancials,
  isPolicyChair,
  policyChairLocked,
  isChair,
  isAdmin,
  chairControlsLocked,
  currentTurn,
  onChanged,
  embedded = false,
  showAllSubViews = false,
}: {
  countryId: CountryId;
  bankApiBasePath: string;
  isForexActive: boolean;
  intervention: InterventionData | null;
  balanceSheet: BalanceSheet | null;
  bankFinancials: BankFinancials | null;
  isPolicyChair: boolean;
  policyChairLocked: boolean;
  isChair: boolean;
  isAdmin: boolean;
  chairControlsLocked: boolean;
  currentTurn: number;
  onChanged: () => void;
  embedded?: boolean;
  showAllSubViews?: boolean;
}) {
  const hasFxPolicy = Boolean(isForexActive && intervention);
  const hasBalanceSheet = Boolean(balanceSheet);
  const [subView, setSubView] = useState<FxSubView>(hasFxPolicy ? "fx-policy" : "balance-sheet");

  const activeView: FxSubView =
    subView === "fx-policy" && hasFxPolicy
      ? "fx-policy"
      : hasBalanceSheet
        ? "balance-sheet"
        : "fx-policy";

  const homeCurrency = balanceSheet?.homeCurrency ?? intervention?.currencyCode ?? "USD";
  const fmt = (amount: number) => formatNativeCurrency(amount, homeCurrency);

  const fxReservesTotal = balanceSheet
    ? balanceSheet.reservePortfolio.foreignEntries.reduce(
        (sum, e) => sum + e.valueInHomeCurrency,
        0
      ) + (balanceSheet.reservePortfolio.spreadFeeReserveBalances?.[homeCurrency] ?? 0)
    : 0;
  const utilizationPct =
    balanceSheet && balanceSheet.systemCap > 0
      ? Math.min(100, (balanceSheet.totalLoansOutstanding / balanceSheet.systemCap) * 100)
      : 0;

  const bandValue = intervention?.policy
    ? intervention.fxRegime === "peg"
      ? `Peg ${formatScore(intervention.policy.floor, 4)}`
      : `${formatScore(intervention.policy.floor, 4)} to ${formatScore(intervention.policy.ceiling, 4)}`
    : "Floating";

  const spreadPct = intervention?.forexSpread
    ? `${Math.round(intervention.forexSpread.strength * 100)}% spread fee`
    : undefined;

  return (
    <div className={embedded ? "space-y-6" : "space-y-6 pb-16"}>
      {/* Compact hairline FX & reserve status strip */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-card-border py-3.5 sm:grid-cols-4">
        <CentralBankFigure
          label="Spot exchange rate"
          value={
            intervention?.currentRate != null
              ? `${formatScore(intervention.currentRate, 4)} ${intervention.currencyCode ?? ""}`
              : "-"
          }
          hint={
            intervention?.fxRegime
              ? `${intervention.fxRegime.charAt(0).toUpperCase()}${intervention.fxRegime.slice(1)} regime`
              : undefined
          }
        />
        <CentralBankFigure
          label="FX reserves"
          value={fmt(fxReservesTotal)}
          hint={spreadPct ?? "Foreign & spread reserves"}
        />
        <CentralBankFigure
          label="Lending reserve"
          value={balanceSheet ? fmt(balanceSheet.bankReserves) : "-"}
          hint={balanceSheet ? `LOC ${formatPercent(utilizationPct, 0)} utilized` : undefined}
        />
        <CentralBankFigure
          label="FX intervention"
          value={bandValue}
          hint={intervention?.policy ? "Active commitment" : "No active band"}
        />
      </div>

      {/* Focused 2-view switcher so FX controls and balance sheet never fight for space */}
      {!showAllSubViews && hasFxPolicy && hasBalanceSheet && (
        <div className="space-y-2">
          <div
            role="tablist"
            aria-label="FX and balance sheet views"
            className="flex gap-1 overflow-x-auto border-b border-card-border"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "fx-policy"}
              onClick={() => setSubView("fx-policy")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                activeView === "fx-policy"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              FX policy &amp; intervention
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === "balance-sheet"}
              onClick={() => setSubView("balance-sheet")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                activeView === "balance-sheet"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Reserves &amp; balance sheet
            </button>
          </div>
          <p className="text-body-sm text-muted">
            {activeView === "fx-policy"
              ? "Manage currency regime, spread fees, and exchange-rate defence."
              : "Reallocate FX and lending reserves, inspect lending capacity and lifetime income."}
          </p>
        </div>
      )}

      {(showAllSubViews || activeView === "fx-policy") && hasFxPolicy && intervention && (
        <CentralBankInterventionTab
          countryId={countryId}
          data={intervention}
          isChair={isPolicyChair}
          isAdmin={isAdmin}
          chairControlsLocked={policyChairLocked}
          currentTurn={currentTurn}
          onChanged={onChanged}
          regimePanel={
            <CurrencyRegimePanel
              previewContext={intervention.previewContext}
              currencyCode={intervention.currencyCode}
              maxSpendPerTurn={intervention.policy?.maxSpendPerTurn}
              bankApiBasePath={bankApiBasePath}
              isChair={isPolicyChair}
              currentTurn={currentTurn}
              onChanged={onChanged}
            />
          }
        />
      )}

      {(showAllSubViews || activeView === "balance-sheet") && hasBalanceSheet && balanceSheet && (
        <CentralBankFinancialsTab
          countryId={countryId}
          balanceSheet={balanceSheet}
          bankFinancials={bankFinancials}
          isChair={isChair}
          isAdmin={isAdmin}
          chairControlsLocked={chairControlsLocked}
          onChanged={onChanged}
        />
      )}
    </div>
  );
}
