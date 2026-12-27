"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { StateFlag } from "@/components/StateFlag";
import {
  EARMARK_ALLOWED_CATEGORIES,
  MAX_EARMARK_RIDERS_PER_BILL,
  MAX_EARMARK_SHARE_OF_BILL,
  type BillEarmarkRider,
} from "@/lib/appropriations/rules/earmarkRiders";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatCount, formatScore } from "@/lib/ui/numbers";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

interface EarmarkStateOption {
  id: string;
  name: string;
}

interface EarmarkRidersResponse {
  earmarkRiders: BillEarmarkRider[];
  totalEarmarkLocal: number;
  billTotalSpendingLocal: number;
  maxRiders: number;
  maxShare: number;
  fiscalHawkPenalty: number;
  canAttach: boolean;
  availableStates?: EarmarkStateOption[];
}

interface EarmarkRidersPanelProps {
  billId: string;
  currencyCode: CurrencyCode;
  onUpdated?: () => Promise<void> | void;
}

const controlClass =
  "rounded-lg border border-card-border bg-background px-3 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none";

export function EarmarkRidersPanel({ billId, currencyCode, onUpdated }: EarmarkRidersPanelProps) {
  const budgetFmt = useBudgetCurrencyFormat(currencyCode);
  const [data, setData] = useState<EarmarkRidersResponse | null>(null);
  const [stateId, setStateId] = useState("");
  const [category, setCategory] = useState<string>(EARMARK_ALLOWED_CATEGORIES[0]);
  const [amountInput, setAmountInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRiders = useCallback(async (): Promise<EarmarkRidersResponse | null> => {
    try {
      const res = await fetch(`/api/bills/${billId}/earmark-riders`);
      if (!res.ok) return null;
      return (await res.json()) as EarmarkRidersResponse;
    } catch {
      // Non-critical enrichment panel; fail silently on network errors.
      return null;
    }
  }, [billId]);

  useEffect(() => {
    let active = true;
    void loadRiders().then((json) => {
      if (!active || !json) return;
      setData(json);
      if (json.availableStates && json.availableStates.length > 0) {
        setStateId((prev) => prev || json.availableStates![0]!.id);
      }
    });
    return () => {
      active = false;
    };
  }, [loadRiders]);

  if (!data) return null;
  if (data.earmarkRiders.length === 0 && !data.canAttach) return null;

  const capLocal =
    data.billTotalSpendingLocal > 0
      ? data.billTotalSpendingLocal * (data.maxShare || MAX_EARMARK_SHARE_OF_BILL)
      : 0;
  const maxRiders = data.maxRiders || MAX_EARMARK_RIDERS_PER_BILL;
  const remainingCap = Math.max(0, capLocal - data.totalEarmarkLocal);
  const stateNameById = new Map(
    (data.availableStates ?? []).map((option) => [option.id, option.name])
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const amountLocal = Number(amountInput);
    if (!stateId.trim()) {
      setError("Select a target state or region.");
      return;
    }
    if (!Number.isFinite(amountLocal) || amountLocal <= 0) {
      setError("Enter a positive earmark amount.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/bills/${billId}/earmark-riders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stateId: stateId.trim(),
          category,
          amountLocal,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not attach regional earmark rider.");
        return;
      }
      setAmountInput("");
      const refreshed = await loadRiders();
      if (refreshed) {
        setData(refreshed);
      }
      await onUpdated?.();
    } catch {
      setError("Network error while attaching regional earmark rider.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-label="Regional earmark riders"
      className="space-y-3 rounded-xl border border-card-border bg-card p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-card-border pb-2">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">Regional Earmark Riders</h3>
          <p className="text-body-sm text-muted">
            <span className="font-mono tabular-nums">
              {data.earmarkRiders.length} / {maxRiders}
            </span>{" "}
            riders ·{" "}
            <span className="font-mono tabular-nums">
              {budgetFmt.formatCompact(data.totalEarmarkLocal)}
            </span>{" "}
            of{" "}
            <span className="font-mono tabular-nums">
              {budgetFmt.formatCompact(capLocal)}
            </span>{" "}
            cap (5% max)
          </p>
        </div>
        {data.fiscalHawkPenalty > 0 && (
          <span className="rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-body-sm font-medium text-warning">
            Fiscal hawk penalty: −{formatScore(data.fiscalHawkPenalty, 1)}
          </span>
        )}
      </div>

      {data.earmarkRiders.length > 0 && (
        <ul className="space-y-2">
          {data.earmarkRiders.map((rider) => (
            <li
              key={rider.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-card-border bg-card-muted/40 px-3 py-2 text-body-sm"
            >
              <div className="flex flex-wrap items-center gap-2">
                <StateFlag stateId={rider.stateId} size="sm" />
                <span className="font-semibold text-foreground">
                  {stateNameById.get(rider.stateId) ?? rider.stateId}
                </span>
                <span className="rounded bg-card px-2 py-0.5 text-muted capitalize">
                  {rider.category}
                </span>
                <span className="font-mono tabular-nums text-muted">Turn {rider.addedAtTurn}</span>
              </div>
              <span className="font-mono font-semibold tabular-nums text-foreground">
                +{budgetFmt.formatCompact(rider.amountLocal)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {data.canAttach && (
        <form onSubmit={handleSubmit} className="space-y-2.5 border-t border-card-border pt-3">
          <div className="text-body-sm font-medium text-foreground">Attach Regional Rider</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {data.availableStates && data.availableStates.length > 0 ? (
              <select
                aria-label="Target region"
                className={controlClass}
                value={stateId}
                onChange={(e) => setStateId(e.target.value)}
              >
                {data.availableStates.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="Target region"
                className={controlClass}
                placeholder="State / Region ID"
                value={stateId}
                onChange={(e) => setStateId(e.target.value)}
              />
            )}

            <select
              aria-label="Earmark category"
              className={controlClass}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {EARMARK_ALLOWED_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat.charAt(0).toUpperCase() + cat.slice(1)}
                </option>
              ))}
            </select>

            <input
              aria-label="Earmark amount"
              type="number"
              min="1"
              step="any"
              className={controlClass}
              placeholder={`Max ${formatCount(Math.floor(remainingCap))}`}
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
            />
          </div>

          {error && <p className="text-body-sm text-error">{error}</p>}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting || remainingCap <= 0}
              className="rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? "Attaching..." : "Attach Regional Rider"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
