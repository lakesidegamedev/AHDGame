"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { useCurrency } from "@/contexts/CurrencyContext";
import {
  CURRENCY_SYMBOLS,
  FOREX_ACTIVE_CURRENCIES,
  type CurrencyCode,
} from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatCompactNumber } from "@/lib/utils/formattersCore";
import { formatPercent } from "@/lib/ui/numbers";
import { RESERVE_POOL_TRANSFER_MAX_FRACTION } from "@/lib/centralBank/reservePoolTransfer";
import type { BalanceSheet, BankFinancials } from "./centralBankTypes";
import { formatNativeCurrency } from "./centralBankUtils";
import { CB_TH, CentralBankFigure, CentralBankSection } from "./CentralBankSection";
import { ProportionBar } from "@/components/corporation/ledger/ProportionBar";

function DenseRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "success" | "warning" | "error";
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-card-border/50 py-1.5 text-body-sm last:border-0">
      <span className="text-muted">{label}</span>
      <span
        className={`font-mono font-semibold tabular-nums ${
          tone === "success"
            ? "text-success"
            : tone === "warning"
              ? "text-warning"
              : tone === "error"
                ? "text-error"
                : "text-foreground"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function resolveDisplayPreferenceLabel(
  preference: string,
  viewerHomeCurrency: CurrencyCode,
  centralBankHomeCurrency: CurrencyCode
): { label: string; differsFromBankHome: boolean } {
  if (preference === "internal") return { label: "Base", differsFromBankHome: true };
  if (preference === "local") {
    return { label: centralBankHomeCurrency, differsFromBankHome: false };
  }
  if (preference === "home") {
    return {
      label: viewerHomeCurrency,
      differsFromBankHome: viewerHomeCurrency !== centralBankHomeCurrency,
    };
  }
  const pinned = preference as CurrencyCode;
  return { label: pinned, differsFromBankHome: pinned !== centralBankHomeCurrency };
}

export function CentralBankFinancialsTab({
  countryId,
  balanceSheet,
  bankFinancials,
  isChair,
  isAdmin,
  chairControlsLocked,
  onChanged,
}: {
  countryId: CountryId;
  balanceSheet: BalanceSheet;
  bankFinancials: BankFinancials | null;
  isChair: boolean;
  isAdmin: boolean;
  chairControlsLocked: boolean;
  onChanged: () => void;
}) {
  const {
    currencyCode: viewerHomeCurrency,
    displayCurrencyPreference,
    formatAmount,
    forexRates,
    toInternalFrom,
  } = useCurrency();

  const {
    homeCurrency,
    totalDeposits,
    bankReserves,
    forexRevenue,
    totalLoansOutstanding,
    systemCap,
    availableCapacity,
    reservePortfolio,
    reservePoolTransferMaxToLending = 0,
    reservePoolTransferMaxToForex = 0,
    reservePoolTransferCooldownRemaining = 0,
  } = balanceSheet;

  const fmt = (amount: number) => formatNativeCurrency(amount, homeCurrency);
  const { label: displayLabel, differsFromBankHome } = resolveDisplayPreferenceLabel(
    displayCurrencyPreference,
    viewerHomeCurrency,
    homeCurrency
  );
  const canShowDisplayPreference = differsFromBankHome && !!forexRates;
  const valueForDisplay = (homeValue: number) =>
    canShowDisplayPreference && displayCurrencyPreference === "internal"
      ? `Base ${formatCompactNumber(toInternalFrom(homeValue, homeCurrency))}`
      : canShowDisplayPreference
        ? formatAmount(toInternalFrom(homeValue, homeCurrency), homeCurrency)
        : formatNativeCurrency(homeValue, homeCurrency);
  const valueColumnLabel = canShowDisplayPreference
    ? `Value (${displayLabel})`
    : `Value (${homeCurrency})`;

  const utilization = systemCap > 0 ? Math.min(1, totalLoansOutstanding / systemCap) : 0;
  const canManage = isAdmin || (isChair && !chairControlsLocked);

  // Pool transfer state
  const [transferDirection, setTransferDirection] = useState<"toLending" | "toForex">("toLending");
  const [transferAmount, setTransferAmount] = useState("");
  const transferCommand = useRef<{ signature: string; id: string } | null>(null);
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferMessage, setTransferMessage] = useState<string | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);

  const transferCap =
    transferDirection === "toLending"
      ? reservePoolTransferMaxToLending
      : reservePoolTransferMaxToForex;
  const transferReady = isAdmin || reservePoolTransferCooldownRemaining <= 0;
  const maxFractionPct = Math.floor(RESERVE_POOL_TRANSFER_MAX_FRACTION * 100);

  // Foreign reserve portfolio state
  const homeSpreadReserve = reservePortfolio.spreadFeeReserveBalances?.[homeCurrency] ?? 0;
  const fxEntries = [
    ...reservePortfolio.foreignEntries,
    ...(homeSpreadReserve > 0
      ? [
          {
            currencyCode: homeCurrency,
            balance: homeSpreadReserve,
            valueInHomeCurrency: homeSpreadReserve,
            shareOfSpreadFeeReserves: 0,
          },
        ]
      : []),
  ]
    .filter((entry) => entry.balance > 0)
    .sort((a, b) => b.valueInHomeCurrency - a.valueInHomeCurrency);
  const totalFxValue = fxEntries.reduce((sum, entry) => sum + entry.valueInHomeCurrency, 0);

  const [fromCurrency, setFromCurrency] = useState<CurrencyCode | "">(
    fxEntries[0]?.currencyCode ?? ""
  );
  const effectiveFromCurrency =
    fxEntries.find((entry) => entry.currencyCode === fromCurrency)?.currencyCode ??
    fxEntries[0]?.currencyCode ??
    "";
  const firstToCurrency =
    FOREX_ACTIVE_CURRENCIES.find((currency) => currency !== effectiveFromCurrency) ?? "USD";
  const [toCurrency, setToCurrency] = useState<CurrencyCode>(firstToCurrency);
  const effectiveToCurrency = toCurrency !== effectiveFromCurrency ? toCurrency : firstToCurrency;
  const [exchangeAmount, setExchangeAmount] = useState("");
  const [exchangeSubmitting, setExchangeSubmitting] = useState(false);
  const [exchangeMessage, setExchangeMessage] = useState<string | null>(null);
  const [exchangeError, setExchangeError] = useState<string | null>(null);

  async function submitPoolTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTransferMessage(null);
    setTransferError(null);
    const parsedAmount = Number(transferAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setTransferError("Enter a positive transfer amount.");
      return;
    }
    const signature = JSON.stringify([countryId, transferDirection, Math.floor(parsedAmount)]);
    if (transferCommand.current?.signature !== signature) {
      transferCommand.current = { signature, id: crypto.randomUUID() };
    }
    setTransferSubmitting(true);
    try {
      const response = await fetch(`/api/country/${countryId}/central-bank/reserve-pool-transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          direction: transferDirection,
          amount: Math.floor(parsedAmount),
          operationId: transferCommand.current.id,
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        if ([400, 403, 409, 422].includes(response.status)) transferCommand.current = null;
        setTransferError(apiErrorText(json, "Reserve pool transfer failed."));
        return;
      }
      transferCommand.current = null;
      const moved = formatNativeCurrency(json.amount, homeCurrency);
      setTransferMessage(
        transferDirection === "toLending"
          ? `Moved ${moved} into lending reserves.`
          : `Moved ${moved} into forex spread revenue.`
      );
      setTransferAmount("");
      onChanged();
    } catch (err) {
      setTransferError(err instanceof Error ? err.message : "Reserve pool transfer failed.");
    } finally {
      setTransferSubmitting(false);
    }
  }

  async function submitExchange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setExchangeMessage(null);
    setExchangeError(null);
    const parsedAmount = Number(exchangeAmount);
    if (!effectiveFromCurrency || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setExchangeError("Enter a positive reserve amount.");
      return;
    }
    setExchangeSubmitting(true);
    try {
      const response = await fetch(`/api/country/${countryId}/central-bank/reserve-exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromCurrency: effectiveFromCurrency,
          toCurrency: effectiveToCurrency,
          amount: parsedAmount,
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        setExchangeError(apiErrorText(json, "Reserve exchange failed."));
        return;
      }
      setExchangeMessage(
        `Converted ${formatNativeCurrency(json.spentAmount, effectiveFromCurrency)} to ${formatNativeCurrency(
          json.receivedAmount,
          effectiveToCurrency
        )}.`
      );
      setExchangeAmount("");
      onChanged();
    } catch (err) {
      setExchangeError(err instanceof Error ? err.message : "Reserve exchange failed.");
    } finally {
      setExchangeSubmitting(false);
    }
  }

  return (
    <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-12">
      {/* Left column: Reserve pools, reallocation & FX holdings */}
      <div className="min-w-0 space-y-8 lg:col-span-6">
        <CentralBankSection
          title="Reserve pools & reallocation"
          action={
            <span className="font-mono text-body-sm text-muted">
              Up to {maxFractionPct}% · max {fmt(transferCap)}
            </span>
          }
        >
          <div className="mb-3.5 grid grid-cols-3 gap-4 border-b border-card-border/60 pb-3">
            <CentralBankFigure label="FX reserves" value={valueForDisplay(totalFxValue)} />
            <CentralBankFigure label="Lending reserve" value={valueForDisplay(bankReserves)} />
            <CentralBankFigure
              label="LOC utilization"
              value={formatPercent(utilization * 100, 0)}
              hint={`${fmt(totalLoansOutstanding)} / ${fmt(systemCap)}`}
            />
          </div>

          {canManage ? (
            <form onSubmit={submitPoolTransfer} className="space-y-3">
              <div className="grid gap-2.5 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <label className="text-body-sm text-muted">
                  Direction
                  <select
                    value={transferDirection}
                    onChange={(event) =>
                      setTransferDirection(event.target.value as "toLending" | "toForex")
                    }
                    className="mt-1 w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                    disabled={transferSubmitting || !transferReady}
                  >
                    <option value="toLending">
                      Forex to lending (max {fmt(reservePoolTransferMaxToLending)})
                    </option>
                    <option value="toForex">
                      Lending to forex (max {fmt(reservePoolTransferMaxToForex)})
                    </option>
                  </select>
                </label>
                <label className="text-body-sm text-muted">
                  Amount ({homeCurrency})
                  <input
                    type="number"
                    min={1}
                    step={1}
                    max={transferCap > 0 ? transferCap : undefined}
                    value={transferAmount}
                    onChange={(event) => setTransferAmount(event.target.value)}
                    className="mt-1 w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                    disabled={transferSubmitting || !transferReady || transferCap <= 0}
                  />
                </label>
                <Button
                  size="sm"
                  type="submit"
                  disabled={
                    transferSubmitting || !transferReady || transferCap <= 0 || !transferAmount
                  }
                >
                  {transferSubmitting ? "Transferring..." : "Transfer"}
                </Button>
              </div>
              {transferCap > 0 && transferReady && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-body-sm text-muted">Quick size:</span>
                  {(
                    [
                      ["25%", 0.25],
                      ["50%", 0.5],
                      ["Max", 1],
                    ] as const
                  ).map(([label, frac]) => (
                    <button
                      key={label}
                      type="button"
                      disabled={transferSubmitting}
                      onClick={() =>
                        setTransferAmount(String(Math.max(1, Math.floor(transferCap * frac))))
                      }
                      className="h-6 rounded-md border border-card-border px-2 text-body-sm font-medium text-muted hover:bg-card-elevated hover:text-foreground"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {!transferReady && (
                <p className="text-body-sm text-warning">
                  Next transfer available in {reservePoolTransferCooldownRemaining} turn
                  {reservePoolTransferCooldownRemaining === 1 ? "" : "s"}.
                </p>
              )}
              {transferMessage && <p className="text-body-sm text-success">{transferMessage}</p>}
              <InlineError error={transferError} className="text-body-sm text-error" />
            </form>
          ) : (
            <p className="text-body-sm text-muted">
              Only the sitting Chair or an administrator can transfer funds between FX and lending
              reserve pools.
            </p>
          )}

          {canManage && fxEntries.length > 0 && (
            <form
              onSubmit={submitExchange}
              className="mt-4 space-y-2.5 border-t border-card-border/60 pt-4"
            >
              <p className="text-body-sm font-semibold text-foreground">Exchange FX reserves</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <select
                  aria-label="Sell reserve currency"
                  value={effectiveFromCurrency}
                  onChange={(e) => setFromCurrency(e.target.value as CurrencyCode)}
                  className="rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                  disabled={exchangeSubmitting}
                >
                  {fxEntries.map((entry) => (
                    <option key={entry.currencyCode} value={entry.currencyCode}>
                      {entry.currencyCode} (
                      {formatNativeCurrency(entry.balance, entry.currencyCode)})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Buy reserve currency"
                  value={effectiveToCurrency}
                  onChange={(e) => setToCurrency(e.target.value as CurrencyCode)}
                  className="rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                  disabled={exchangeSubmitting}
                >
                  {FOREX_ACTIVE_CURRENCIES.filter((c) => c !== effectiveFromCurrency).map((c) => (
                    <option key={c} value={c}>
                      To {c}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={1}
                    step="any"
                    value={exchangeAmount}
                    onChange={(e) => setExchangeAmount(e.target.value)}
                    placeholder={`Amount (${CURRENCY_SYMBOLS[effectiveFromCurrency as CurrencyCode] ?? ""})`}
                    className="min-w-0 flex-1 rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                    disabled={exchangeSubmitting}
                  />
                  <Button size="sm" type="submit" disabled={exchangeSubmitting || !exchangeAmount}>
                    Swap
                  </Button>
                </div>
              </div>
              {exchangeMessage && <p className="text-body-sm text-success">{exchangeMessage}</p>}
              <InlineError error={exchangeError} className="text-body-sm text-error" />
            </form>
          )}
        </CentralBankSection>

        {fxEntries.length > 0 && (
          <CentralBankSection title="FX reserve holdings">
            <div className="overflow-x-auto">
              <table className="w-full text-body-sm">
                <thead>
                  <tr>
                    <th scope="col" className={CB_TH}>
                      Currency
                    </th>
                    <th scope="col" className={`${CB_TH} text-right`}>
                      Balance
                    </th>
                    <th scope="col" className={`${CB_TH} text-right`}>
                      {valueColumnLabel}
                    </th>
                    <th scope="col" className={`${CB_TH} text-right`}>
                      Mix
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {fxEntries.map((entry) => {
                    const mix =
                      totalFxValue > 0 ? (entry.valueInHomeCurrency / totalFxValue) * 100 : 0;
                    return (
                      <tr
                        key={entry.currencyCode}
                        className="border-b border-card-border/50 last:border-0"
                      >
                        <td className="py-1.5 pr-3 font-semibold text-foreground">
                          {entry.currencyCode}
                        </td>
                        <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-muted">
                          {formatNativeCurrency(entry.balance, entry.currencyCode)}
                        </td>
                        <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-foreground">
                          {valueForDisplay(entry.valueInHomeCurrency)}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums text-muted">
                          {formatPercent(mix, 1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CentralBankSection>
        )}
      </div>

      {/* Right column: Balance sheet & lending income */}
      <div className="min-w-0 space-y-8 lg:col-span-6">
        <CentralBankSection
          title={`Balance sheet & lending capacity (${homeCurrency})`}
          action={<span className="font-mono text-body-sm text-muted">70% pool cap</span>}
        >
          <DenseRow label="Total savings deposits" value={fmt(totalDeposits)} />
          <DenseRow label="Lending reserves" value={fmt(bankReserves)} />
          <DenseRow label="Forex spread revenue" value={fmt(forexRevenue)} />
          <DenseRow label="System lending cap" value={fmt(systemCap)} />
          <DenseRow
            label="Personal loans outstanding"
            value={fmt(totalLoansOutstanding)}
            tone={utilization > 0.85 ? "error" : utilization > 0.6 ? "warning" : undefined}
          />
          <div className="my-2">
            <ProportionBar
              pct={utilization * 100}
              tone={utilization > 0.85 ? "error" : utilization > 0.6 ? "warning" : "info"}
            />
          </div>
          <DenseRow
            label="Available borrowing capacity"
            value={fmt(availableCapacity)}
            tone={availableCapacity > 0 ? undefined : "error"}
          />
        </CentralBankSection>

        {bankFinancials && (
          <CentralBankSection title={`Lending income (${homeCurrency}) · lifetime`}>
            <DenseRow
              label="LOC interest charged"
              value={`+${fmt(Math.abs(bankFinancials.locInterestAccruedLifetime))}`}
              tone="success"
            />
            <DenseRow
              label="SBA interest received"
              value={`+${fmt(bankFinancials.sbaInterestReceived ?? 0)}`}
              tone="success"
            />
            <DenseRow
              label="Deposit interest paid"
              value={`-${fmt(Math.abs(bankFinancials.savingsInterestExpenseLifetime))}`}
              tone="error"
            />
            <DenseRow
              label="Net interest income"
              value={`${bankFinancials.netInterestIncomeLifetime >= 0 ? "+" : "-"}${fmt(Math.abs(bankFinancials.netInterestIncomeLifetime))}`}
              tone={bankFinancials.netInterestIncomeLifetime >= 0 ? "success" : "error"}
            />
            <DenseRow
              label="LOC interest received (cash)"
              value={fmt(bankFinancials.locInterestReceivedLifetime)}
            />
            <DenseRow
              label="SBA principal outstanding"
              value={fmt(bankFinancials.sbaOutstanding ?? 0)}
            />
            <DenseRow
              label="National treasury subsidies to private lenders"
              value={fmt(bankFinancials.sbaInterestPaid ?? 0)}
            />
          </CentralBankSection>
        )}
      </div>
    </div>
  );
}
