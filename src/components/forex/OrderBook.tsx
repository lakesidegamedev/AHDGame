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
    <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      {error && (
        <div className="border-b border-error/20 bg-error/5 px-5 py-2.5 text-body-sm text-error">
          {error}
        </div>
      )}
      <div className="flex flex-col gap-2 border-b border-card-border px-5 pt-3.5 sm:flex-row sm:items-end sm:justify-between">
        <div className="pb-2.5">
          <h2 className="text-body font-semibold text-foreground">Order book</h2>
          <p className="mt-0.5 text-body-sm text-muted">Open limit orders from other players</p>
        </div>
        {pairs.length > 0 && (
          <div
            className="flex items-center gap-1 overflow-x-auto"
            role="group"
            aria-label="Filter order book by pair"
          >
            <button
              type="button"
              aria-pressed={pairFilter === "all"}
              onClick={() => setPairFilter("all")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 text-body-sm font-medium transition-colors ${
                pairFilter === "all"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              All
            </button>
            {pairs.map((pair) => (
              <button
                key={pair}
                type="button"
                aria-pressed={pairFilter === pair}
                onClick={() => setPairFilter(pair)}
                className={`shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 font-mono text-body-sm font-medium transition-colors ${
                  pairFilter === pair
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                {pair}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-body-sm">
          <thead>
            <tr className="border-b border-card-border bg-card-elevated/40 text-body-sm uppercase tracking-[0.06em] text-muted">
              <th className="px-2.5 py-2.5 text-left font-medium sm:px-4">Trader</th>
              <th className="px-2.5 py-2.5 text-left font-medium sm:px-4">Pair</th>
              <th className="px-2.5 py-2.5 text-right font-medium sm:px-4">Amount</th>
              <th className="px-2.5 py-2.5 text-right font-medium sm:px-4">Limit</th>
              <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">Filled</th>
              <th className="px-2.5 py-2.5 text-right font-medium sm:px-4">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-card-border/50">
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
                    <td className="px-2.5 py-2.5 font-medium text-foreground text-body-sm sm:px-4 sm:py-3 sm:text-body">
                      {o.characterName}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3">
                      <span className="font-mono text-body-sm font-medium sm:text-body-sm">
                        {o.fromCurrency} → {o.toCurrency}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 text-right font-mono tabular-nums text-body-sm sm:px-4 sm:py-3 sm:text-body-sm">
                      {formatAmount(remaining)}
                      <span className="ml-1 text-body-sm text-muted sm:text-body-sm">
                        {o.fromCurrency}
                      </span>
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-body-sm sm:px-4 sm:py-3 sm:text-body-sm">
                      {o.limitRate != null ? formatLimitRate(o.limitRate) : "-"}
                    </td>
                    <td className="px-4 py-3 text-right hidden sm:table-cell">
                      <span className="text-body-sm tabular-nums text-muted">{filledPct}%</span>
                    </td>
                    <td className="px-2.5 py-2.5 text-right sm:px-4 sm:py-3">
                      <button
                        onClick={() => handleFill(o._id)}
                        disabled={filling === o._id}
                        className="rounded-md bg-primary px-2.5 py-1 text-body-sm font-bold text-primary-foreground hover:bg-primary/90 transition-colors disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border sm:px-3 sm:text-body-sm"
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
