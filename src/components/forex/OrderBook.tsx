"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useMemo } from "react";
import type { OrderDisplay } from "@/app/country/[code]/forex/types";
import { formatAmount, formatLimitRate } from "./formatters";

interface Props {
  orders: OrderDisplay[];
  onFilled?: () => void;
}

export function OrderBook({ orders, onFilled }: Props) {
  const [filling, setFilling] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pairFilter, setPairFilter] = useState("all");

  const openOrders = orders.filter((o) => o.status === "open" || o.status === "partial");

  // Build unique pair list for filter
  const pairs = useMemo(() => {
    const set = new Set(openOrders.map((o) => `${o.fromCurrency}/${o.toCurrency}`));
    return Array.from(set).sort();
  }, [openOrders]);

  const filtered =
    pairFilter === "all"
      ? openOrders
      : openOrders.filter((o) => `${o.fromCurrency}/${o.toCurrency}` === pairFilter);

  const handleFill = async (orderId: string) => {
    setFilling(orderId);
    try {
      const res = await fetch(`/api/forex/orders/${orderId}/fill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(apiErrorText(data, "Failed to fill order"));
      } else {
        onFilled?.();
      }
    } catch {
      setError("Network error");
    } finally {
      setFilling(null);
    }
  };

  return (
    <div className="rounded-xl border border-card-border bg-card shadow-sm overflow-hidden">
      {error && (
        <div className="mb-4 rounded-lg border border-error/20 bg-error/5 px-4 py-2 text-body text-error">
          {error}
        </div>
      )}
      <div className="px-5 py-4 border-b border-card-border flex items-center justify-between gap-4">
        <div>
          <h2 className="text-body font-bold text-foreground">Order book</h2>
          <p className="text-body-sm text-muted mt-0.5">Open limit orders from other players</p>
        </div>
        {pairs.length > 0 && (
          <div className="flex gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setPairFilter("all")}
              className={`rounded-full px-2.5 py-1 text-body-sm font-medium transition-colors ${
                pairFilter === "all"
                  ? "bg-primary text-primary-foreground border-transparent"
                  : "bg-card-elevated text-muted hover:text-foreground"
              }`}
            >
              All
            </button>
            {pairs.map((pair) => (
              <button
                key={pair}
                type="button"
                onClick={() => setPairFilter(pair)}
                className={`rounded-full px-2.5 py-1 text-body-sm font-mono font-medium transition-colors ${
                  pairFilter === pair
                    ? "bg-primary text-primary-foreground border-transparent"
                    : "bg-card-elevated text-muted hover:text-foreground"
                }`}
              >
                {pair}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-body">
          <thead>
            <tr className="border-b border-card-border bg-card-elevated">
              <th className="px-4 py-3 text-left text-body-sm font-medium text-muted">Trader</th>
              <th className="px-4 py-3 text-left text-body-sm font-medium text-muted">Pair</th>
              <th className="px-4 py-3 text-right text-body-sm font-medium text-muted">Amount</th>
              <th className="px-4 py-3 text-right text-body-sm font-medium text-muted">
                Limit rate
              </th>
              <th className="px-4 py-3 text-right text-body-sm font-medium text-muted hidden sm:table-cell">
                Filled
              </th>
              <th className="px-4 py-3 text-right text-body-sm font-medium text-muted">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-card-border">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted">
                  {openOrders.length === 0
                    ? "No open orders on the book."
                    : `No orders for ${pairFilter}.`}
                </td>
              </tr>
            ) : (
              filtered.map((o, idx) => {
                const remaining = o.amount - o.filledAmount;
                const filledPct =
                  o.amount > 0 ? ((o.filledAmount / o.amount) * 100).toFixed(0) : "0";
                return (
                  <tr key={o._id} className={idx % 2 === 0 ? "bg-card" : "bg-card-elevated/50"}>
                    <td className="px-4 py-3 font-medium text-foreground text-body">
                      {o.characterName}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono text-body-sm font-medium">
                        {o.fromCurrency} → {o.toCurrency}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-body-sm">
                      {formatAmount(remaining)}
                      <span className="ml-1 text-body-sm text-muted">{o.fromCurrency}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-body-sm">
                      {o.limitRate != null ? formatLimitRate(o.limitRate) : "—"}
                    </td>
                    <td className="px-4 py-3 text-right hidden sm:table-cell">
                      <span className="text-body-sm tabular-nums text-muted">{filledPct}%</span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => handleFill(o._id)}
                        disabled={filling === o._id}
                        className="rounded-md bg-primary px-3 py-1 text-body-sm font-bold text-primary-foreground hover:bg-primary/90 transition-colors disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
                      >
                        {filling === o._id ? "..." : "Fill"}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
