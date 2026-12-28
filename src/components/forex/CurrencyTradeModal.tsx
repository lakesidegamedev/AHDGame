"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useId } from "react";
import type { ExchangeRateDisplay, WalletBalances } from "@/app/country/[code]/forex/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  FOREX_ACTIVE_CURRENCIES,
  MARKET_MAKER_SPREAD,
  LIMIT_ORDER_SPREAD,
} from "@/lib/constants/currencies";
import { calculateSpreadFee } from "@/lib/currency/rules/spreadFees";
import { playerTradeFeeRate, recentVolumeAnchorOf } from "@/lib/currency/tradeFees";
import {
  marketMakerDestinationCredit,
  resolveMarketMakerSpend,
} from "@/lib/currency/rules/marketMakerQuote";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import { CountryFlag } from "@/components/CountryFlag";
import { CURRENCY_FLAG_CODE } from "@/components/forex/currencyDisplay";
import { requestCharacterStatsRefetch } from "@/lib/characterStatsSync";
import { useDialogA11y } from "@/components/ui/useDialogA11y";
import { formatLimitRate } from "./formatters";

type TradeMethod = "market" | "limit";

const SPREAD: Record<TradeMethod, number> = {
  market: MARKET_MAKER_SPREAD,
  limit: LIMIT_ORDER_SPREAD,
};

const METHOD_LABEL: Record<TradeMethod, string> = {
  market: "Market Order",
  limit: "Limit Order",
};

const percent = (rate: number) => `${(rate * 100).toFixed(2).replace(/\.?0+$/, "")}%`;

const METHOD_DESC: Record<TradeMethod, string> = {
  market: `Instant execution at the current rate. Base fee ${percent(MARKET_MAKER_SPREAD)}.`,
  limit: `Executes when the rate reaches your target. Base fee ${percent(LIMIT_ORDER_SPREAD)}.`,
};

interface Props {
  open: boolean;
  onClose: () => void;
  rates: ExchangeRateDisplay[];
  wallet: WalletBalances | null;
  initialFrom?: CurrencyCode;
  initialTo?: CurrencyCode;
  onTradeComplete: () => void;
}

export function CurrencyTradeModal({
  open,
  onClose,
  rates,
  wallet,
  initialFrom,
  initialTo,
  onTradeComplete,
}: Props) {
  const { dialogProps, titleId } = useDialogA11y(onClose);
  const available = FOREX_ACTIVE_CURRENCIES.filter((c) =>
    rates.some((r) => r.currencyCode === c && r.tradable !== false)
  );
  const isBlocked = (code: CurrencyCode) =>
    rates.some((r) => r.currencyCode === code && r.tradable === false);

  const openingPair = (): { from: CurrencyCode; to: CurrencyCode } => {
    const wantedFrom = initialFrom ?? wallet?.homeCurrency ?? available[0] ?? "USD";
    // A planned economy's money cannot be traded, so never open on it.
    const openFrom = isBlocked(wantedFrom)
      ? (available.find((c) => c !== initialTo) ?? "USD")
      : wantedFrom;
    const wantedTo = initialTo ?? available.find((c) => c !== openFrom) ?? "GBP";
    const openTo =
      wantedTo === openFrom || isBlocked(wantedTo)
        ? (available.find((c) => c !== openFrom) ?? "GBP")
        : wantedTo;
    return { from: openFrom, to: openTo };
  };
  const initialPair = openingPair();

  const idBase = useId();
  const [method, setMethod] = useState<TradeMethod>("market");
  const [from, setFrom] = useState<CurrencyCode>(initialPair.from);
  const [to, setTo] = useState<CurrencyCode>(initialPair.to);
  const [amount, setAmount] = useState("");
  const [limitRate, setLimitRate] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);

  // Reset when opened with new pair
  useEffect(() => {
    if (open) {
      const pair = openingPair();
      setFrom(pair.from);
      setTo(pair.to);
      setAmount("");
      setLimitRate("");
      setError("");
      setSuccess(false);
      setMethod("market");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFrom, initialTo]);

  // Escape to close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (open) window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);

  if (!open) return null;

  const fromQuote = rates.find((r) => r.currencyCode === from);
  const toQuote = rates.find((r) => r.currencyCode === to);
  const fromRate = fromQuote?.rate ?? 1;
  const toRate = toQuote?.rate ?? 1;
  const crossRate = toRate / fromRate;
  const amt = parseFloat(amount) || 0;
  const personalBalance = wallet?.personal?.[from] ?? 0;
  const spend =
    method === "market" && wallet ? resolveMarketMakerSpend(amt, personalBalance, from) : null;
  const quotedAmount = spend && "spend" in spend ? spend.spend : amt;
  // The same fee the server charges, except that it cannot see what you already
  // converted in the last 24 turns, so a trader who has been busy pays more.
  const feeRate = playerTradeFeeRate({
    baseSpread: SPREAD[method],
    tradeAnchor: fromRate > 0 ? quotedAmount / fromRate : 0,
    fromVolumeAnchor: recentVolumeAnchorOf(fromQuote),
    toVolumeAnchor: recentVolumeAnchorOf(toQuote),
  });
  const spread = calculateSpreadFee(quotedAmount, feeRate);
  const received =
    spend && "error" in spend ? 0 : marketMakerDestinationCredit(quotedAmount - spread, crossRate);

  const swap = () => {
    setFrom(to);
    setTo(from);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amt || amt <= 0) {
      setError("Enter a valid amount");
      return;
    }
    if (method === "limit" && !(parseFloat(limitRate) > 0)) {
      setError("Enter a valid limit rate");
      return;
    }
    setSubmitting(true);
    setError("");

    try {
      const body =
        method === "market"
          ? { fromCurrency: from, toCurrency: to, amount: amt }
          : {
              fromCurrency: from,
              toCurrency: to,
              amount: amt,
              type: "limit",
              limitRate: parseFloat(limitRate),
            };

      const res = await fetch(method === "market" ? "/api/forex/exchange" : "/api/forex/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(apiErrorText(data, "Trade failed"));
        setSubmitting(false);
        return;
      }

      setSuccess(true);
      requestCharacterStatsRefetch();
      onTradeComplete();
      setTimeout(onClose, 1500);
    } catch {
      setError("Network error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" {...dialogProps}>
      <button
        type="button"
        className="absolute inset-0 bg-black/60"
        onClick={onClose}
        aria-label="Close dialog"
      />
      <div className="relative w-full max-w-md rounded-xl border border-card-border bg-card shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-card-border">
          <h2 id={titleId} className="text-body-lg font-bold text-foreground">
            Exchange currency
          </h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-muted hover:text-foreground hover:bg-card-elevated transition-colors"
          >
            ✕
          </button>
        </div>

        {/* Method tabs */}
        <div className="flex border-b border-card-border px-5">
          {(["market", "limit"] as TradeMethod[]).map((m) => {
            const active = method === m;
            return (
              <button
                key={m}
                type="button"
                aria-pressed={active}
                onClick={() => setMethod(m)}
                className={`flex-1 border-b-2 py-2.5 text-body-sm font-medium transition-colors ${
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                {METHOD_LABEL[m]}
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-body-sm text-muted">{METHOD_DESC[method]}</p>

          {/* Currency pair */}
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              <label className="mb-1 flex items-center gap-1.5 text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
                <span aria-hidden="true" className="inline-flex shrink-0">
                  <CountryFlag
                    country={(CURRENCY_FLAG_CODE[from] ?? from).toUpperCase()}
                    size="sm"
                  />
                </span>
                <span>From</span>
              </label>
              <select
                value={from}
                onChange={(e) => {
                  const newFrom = e.target.value as CurrencyCode;
                  // Auto-swap when the picked From matches current To, otherwise the
                  // To <select> would silently desync (filtered options vs. stale state).
                  if (newFrom === to) setTo(from);
                  setFrom(newFrom);
                }}
                className="h-9 w-full rounded-md border border-card-border bg-background px-2.5 font-mono text-body-sm font-medium text-foreground focus:border-primary focus:outline-none"
              >
                {available.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <div className="mt-1 font-mono text-body-sm tabular-nums text-muted">
                Balance: {formatCurrencyFaceAmount(personalBalance ?? 0, from)}
              </div>
            </div>

            <button
              type="button"
              onClick={swap}
              className="mt-6 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-card-border bg-background text-body text-muted transition-colors hover:bg-card-elevated hover:text-foreground"
              title="Swap currencies"
              aria-label="Swap currencies"
            >
              ⇄
            </button>

            <div className="flex-1 min-w-0">
              <label className="mb-1 flex items-center gap-1.5 text-body-sm font-medium uppercase tracking-[0.06em] text-muted">
                <span aria-hidden="true" className="inline-flex shrink-0">
                  <CountryFlag country={(CURRENCY_FLAG_CODE[to] ?? to).toUpperCase()} size="sm" />
                </span>
                <span>To</span>
              </label>
              <select
                value={to}
                onChange={(e) => setTo(e.target.value as CurrencyCode)}
                className="h-9 w-full rounded-md border border-card-border bg-background px-2.5 font-mono text-body-sm font-medium text-foreground focus:border-primary focus:outline-none"
              >
                {available
                  .filter((c) => c !== from)
                  .map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
              </select>
              <div className="mt-1 font-mono text-body-sm tabular-nums text-muted">
                1 {from} = {crossRate >= 10 ? crossRate.toFixed(2) : crossRate.toFixed(4)} {to}
              </div>
            </div>
          </div>

          {/* Exact amount input + slider */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`${idBase}-exact-amount`}
                className="text-body-sm font-medium uppercase tracking-[0.06em] text-muted"
              >
                Amount ({from})
              </label>
              <div className="flex items-center gap-1">
                {[0.25, 0.5].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    disabled={personalBalance <= 0}
                    onClick={() => setAmount(String(Math.floor(personalBalance * pct * 100) / 100))}
                    className="rounded border border-card-border bg-background px-1.5 py-0.5 font-mono text-body-sm text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-40"
                  >
                    {Math.round(pct * 100)}%
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setAmount(String(personalBalance))}
                  className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-body-sm font-medium text-primary transition-colors hover:bg-primary/20"
                >
                  Max: {formatCurrencyFaceAmount(personalBalance, from)}
                </button>
              </div>
            </div>
            <input
              id={`${idBase}-exact-amount`}
              type="number"
              inputMode="decimal"
              min="0"
              max={personalBalance > 0 ? personalBalance : undefined}
              step="any"
              value={amount}
              placeholder={`Enter amount in ${from}`}
              onChange={(e) => setAmount(e.target.value)}
              className="h-9 w-full rounded-md border border-card-border bg-background px-3 font-mono text-body-sm tabular-nums text-foreground placeholder:text-muted/60 focus:border-primary focus:outline-none"
            />
            <input
              id={`${idBase}-amount`}
              type="range"
              aria-label={`Slide amount in ${from}`}
              min={0}
              max={Math.max(personalBalance, 1)}
              step={1}
              value={Math.min(amt, Math.max(personalBalance, 1))}
              onChange={(e) => setAmount(e.target.value)}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-card-border accent-primary"
            />
          </div>

          {/* Limit rate input */}
          {method === "limit" && (
            <div>
              <label
                htmlFor={`${idBase}-limit-rate`}
                className="text-body-sm font-medium text-muted mb-1 block"
              >
                Limit rate ({to}/{from})
              </label>
              <input
                id={`${idBase}-limit-rate`}
                type="number"
                value={limitRate}
                onChange={(e) => setLimitRate(e.target.value)}
                min="0.000001"
                step="any"
                placeholder={crossRate >= 10 ? crossRate.toFixed(2) : crossRate.toFixed(4)}
                className="w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
              />
              <p className="mt-1 text-body-sm text-muted">
                Order fills when rate reaches this level.
              </p>
            </div>
          )}

          {/* Preview */}
          {amt > 0 && (
            <div className="rounded-lg border border-card-border bg-card-elevated px-4 py-3 space-y-1 text-body-sm">
              <div className="flex justify-between">
                <span className="text-muted">You send</span>
                <span className="font-medium tabular-nums">
                  {formatCurrencyFaceAmount(quotedAmount, from)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Fee (about {percent(feeRate)})</span>
                <span className="text-error tabular-nums">
                  −{formatCurrencyFaceAmount(spread, from)}
                </span>
              </div>
              {method === "market" && (
                <div className="flex justify-between border-t border-card-border pt-1">
                  <span className="font-semibold text-foreground">Estimated receipt</span>
                  <span className="font-bold text-success tabular-nums">
                    {formatCurrencyFaceAmount(received, to)}
                  </span>
                </div>
              )}
              {method === "limit" && (
                <div className="text-muted pt-1 border-t border-card-border">
                  Order placed; fills when rate hits{" "}
                  <span className="font-medium text-foreground">
                    {formatLimitRate(parseFloat(limitRate))}
                  </span>
                  .
                </div>
              )}
              <p className="border-t border-card-border pt-1 text-muted">
                Bigger trades and quieter currencies pay a higher fee. It counts everything you
                converted in the last 24 turns, so it can come out higher than shown.
              </p>
            </div>
          )}

          <InlineError error={error} className="text-body-sm text-error" />
          {success && <p className="text-body-sm text-success">Trade executed!</p>}

          <button
            type="submit"
            disabled={submitting || !amt || amt <= 0}
            className="w-full rounded-lg bg-primary px-4 py-2.5 text-body font-semibold text-primary-foreground hover:bg-primary/90 transition-colors disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
          >
            {submitting ? "Processing…" : method === "market" ? "Exchange now" : "Place order"}
          </button>
        </form>
      </div>
    </div>
  );
}
