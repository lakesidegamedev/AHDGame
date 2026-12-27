"use client";

import { useState, useEffect } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { LocalTime } from "@/components/time/LocalTime";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatAmount } from "./formatters";

interface TradeEntry {
  _id: string;
  fromCurrency: CurrencyCode;
  toCurrency: CurrencyCode;
  amount: number;
  rate: number;
  spread: number;
  turn: number;
  createdAt: string;
  buyerName: string | null;
  /** null means the counterparty was the market maker */
  sellerName: string | null;
}

const DATE_LABEL_OPTIONS = {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;

export function PublicTradeHistory() {
  const [trades, setTrades] = useState<TradeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/forex/trades")
      .then((r) => r.json())
      .then((data) => {
        setTrades(data.trades ?? []);
        setLoading(false);
      })
      .catch(() => {
        setError("Failed to load trade feed");
        setLoading(false);
      });
  }, []);

  if (loading) {
    return (
      <div className="rounded-xl border border-card-border bg-card shadow-sm overflow-hidden">
        <div className="space-y-1.5 border-b border-card-border px-5 py-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-3 w-48" />
        </div>
        <div className="min-h-[240px] space-y-3 p-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-error/20 bg-error/5 p-6 text-center text-error text-body">
        {error}
      </div>
    );
  }

  if (trades.length === 0) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-8 text-center">
        <p className="text-muted text-body">No trades in the last 48 turns.</p>
        <p className="text-muted/60 text-body-sm mt-1">
          All executed market and limit order trades appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-card-border bg-card shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-card-border">
        <h2 className="text-body font-bold text-foreground">Trade feed</h2>
        <p className="text-body-sm text-muted mt-0.5">
          All trades in the last 48 turns — {trades.length} shown
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-body">
          <thead>
            <tr className="border-b border-card-border bg-card-elevated">
              <th className="px-4 py-3 text-left text-body-sm font-medium text-muted">Date</th>
              <th className="px-4 py-3 text-left text-body-sm font-medium text-muted">Pair</th>
              <th className="px-4 py-3 text-left text-body-sm font-medium text-muted hidden sm:table-cell">
                Buyer
              </th>
              <th className="px-4 py-3 text-left text-body-sm font-medium text-muted hidden sm:table-cell">
                Seller
              </th>
              <th className="px-4 py-3 text-right text-body-sm font-medium text-muted">Amount</th>
              <th className="px-4 py-3 text-right text-body-sm font-medium text-muted hidden md:table-cell">
                Rate
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-card-border">
            {trades.map((trade, idx) => (
              <tr key={trade._id} className={idx % 2 === 0 ? "bg-card" : "bg-card-elevated/30"}>
                <td className="px-4 py-3 text-body-sm text-muted whitespace-nowrap">
                  <LocalTime value={trade.createdAt} options={DATE_LABEL_OPTIONS} />
                </td>
                <td className="px-4 py-3">
                  <span className="font-mono text-body-sm font-medium text-foreground">
                    {trade.fromCurrency} → {trade.toCurrency}
                  </span>
                </td>
                <td className="px-4 py-3 text-body-sm text-foreground hidden sm:table-cell">
                  {trade.buyerName ?? <span className="text-muted italic">Unknown</span>}
                </td>
                <td className="px-4 py-3 text-body-sm hidden sm:table-cell">
                  {trade.sellerName ? (
                    <span className="text-foreground">{trade.sellerName}</span>
                  ) : (
                    <span className="text-muted italic">Market</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right font-mono tabular-nums text-body-sm text-foreground">
                  {formatAmount(trade.amount)}
                </td>
                <td className="px-4 py-3 text-right font-mono tabular-nums text-body-sm text-muted hidden md:table-cell">
                  {trade.rate >= 10 ? trade.rate.toFixed(2) : trade.rate.toFixed(4)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
