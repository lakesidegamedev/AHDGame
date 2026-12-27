"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  calculateSovereignBuybackQuote,
  type SovereignBuybackQuote,
} from "@/lib/bonds/rules/sovereignBuyback";
import type {
  EligibleSovereignBuybackTranche,
  SovereignBuybackOverview,
} from "@/lib/bonds/sovereignBuyback";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import { formatFundsCompact } from "@/lib/utils/formattersCore";

function computeInitialUnits(
  data: SovereignBuybackOverview,
  tranche: EligibleSovereignBuybackTranche
): number {
  const byCash =
    tranche.pricePerUnit > 0 ? Math.floor(data.maxSpendableCashLocal / tranche.pricePerUnit) : 0;
  const byTurnCap = Math.floor(data.remainingTurnCapFaceLocal / 1_000);
  const initialMax = Math.max(0, Math.min(tranche.totalUnits, byCash, byTurnCap));
  return Math.max(1, initialMax || tranche.totalUnits);
}

interface SovereignBuybackPanelProps {
  countryId: CountryId;
  sym: string;
  /** Multiplier from native local currency to the viewer's display currency. */
  scaleFactor?: number;
  reloadNonce: number;
  onBuybackComplete?: () => void;
}

export function SovereignBuybackPanel({
  countryId,
  sym,
  scaleFactor = 1,
  reloadNonce,
  onBuybackComplete,
}: SovereignBuybackPanelProps) {
  const endpoint = `/api/country/${countryId.toLowerCase()}/treasury/buyback`;
  const [overview, setOverview] = useState<SovereignBuybackOverview | null>(null);
  const [selectedBondId, setSelectedBondId] = useState<string>("");
  const selectedBondIdRef = useRef<string>("");
  const [units, setUnits] = useState<number>(1);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadOverview = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(endpoint, { signal, cache: "no-store" });
      if (!response.ok) return null;
      return (await response.json()) as SovereignBuybackOverview;
    },
    [endpoint]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal)
      .then((data) => {
        if (controller.signal.aborted || !data) return;
        setOverview(data);
        const nextTranche =
          data.tranches.find((tranche) => tranche.bondId === selectedBondIdRef.current) ??
          data.tranches[0] ??
          null;
        const nextId = nextTranche?.bondId ?? "";
        selectedBondIdRef.current = nextId;
        setSelectedBondId(nextId);
        if (nextTranche) {
          setUnits(computeInitialUnits(data, nextTranche));
        }
        setConfirming(false);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [loadOverview, reloadNonce]);

  const selectedTranche = useMemo(
    () => overview?.tranches.find((t) => t.bondId === selectedBondId) ?? null,
    [overview, selectedBondId]
  );

  const maxAffordableUnits = useMemo(() => {
    if (!overview || !selectedTranche) return 0;
    const byCash =
      selectedTranche.pricePerUnit > 0
        ? Math.floor(overview.maxSpendableCashLocal / selectedTranche.pricePerUnit)
        : 0;
    const byTurnCap = Math.floor(overview.remainingTurnCapFaceLocal / 1_000);
    return Math.max(0, Math.min(selectedTranche.totalUnits, byCash, byTurnCap));
  }, [overview, selectedTranche]);

  const quoteResult = useMemo(() => {
    if (!overview || !selectedTranche) return null;
    return calculateSovereignBuybackQuote({
      bond: {
        issuerType: "sovereign",
        matured: false,
        defaulted: false,
        maturityTurn: selectedTranche.maturityTurn,
        totalIssued: selectedTranche.outstandingFaceLocal,
        publicFloat: selectedTranche.publicFloatUnits,
        centralBankHoldings: selectedTranche.centralBankUnits,
        couponRate: selectedTranche.couponRate,
        holders: selectedTranche.holderUnits > 0 ? [{ units: selectedTranche.holderUnits }] : [],
      },
      unitsToRetire: units,
      currentTurn: overview.currentTurn,
      treasuryCashLocal: overview.treasuryCashLocal,
      annualPrimarySpendingLocal: overview.annualPrimarySpendingLocal,
      totalNationalDebtLocal: overview.totalNationalDebtLocal,
      ratioGdpLocal: overview.ratioGdpLocal,
      alreadyRetiredFaceThisTurn: overview.alreadyRetiredFaceThisTurn,
    });
  }, [overview, selectedTranche, units]);

  const money = (value: number) => formatFundsCompact(value * scaleFactor, sym);

  if (!overview || overview.tranches.length === 0) return null;

  const quote: SovereignBuybackQuote | undefined = quoteResult?.quote;
  const canSubmit = Boolean(overview.canExecute && quoteResult?.ok && !submitting);

  async function handleConfirmBuyback() {
    if (!selectedTranche || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bondId: selectedTranche.bondId, units }),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        receipt?: {
          retiredFaceLocal: number;
          totalCashCostLocal: number;
          annualInterestSavingsLocal: number;
        };
      } | null;
      if (!response.ok || !body?.receipt) {
        throw new Error(body?.error ?? "Could not execute sovereign debt buyback.");
      }
      setNotice(
        `Retired ${money(body.receipt.retiredFaceLocal)} principal for ${money(body.receipt.totalCashCostLocal)}, saving ${money(body.receipt.annualInterestSavingsLocal)}/yr in debt service.`
      );
      setConfirming(false);
      const refreshed = await loadOverview();
      if (refreshed) setOverview(refreshed);
      onBuybackComplete?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not execute buyback.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      className="rounded-xl border border-card-border bg-card p-4 space-y-4"
      aria-label="Early sovereign debt buyback"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">
            Early sovereign debt buyback
          </h3>
          <p className="text-body-sm text-muted">
            Retire outstanding sovereign bond tranches ahead of maturity using surplus Treasury cash
            above the 4-turn operating reserve floor.
          </p>
        </div>
        <div className="text-right text-body-sm tabular-nums">
          <div className="text-muted">
            Spendable above floor:{" "}
            <span className="font-semibold text-foreground">
              {money(overview.maxSpendableCashLocal)}
            </span>
          </div>
          <div className="text-muted">
            Reserve floor: {money(overview.cashFloorLocal)} · Turn cap remaining:{" "}
            {money(overview.remainingTurnCapFaceLocal)}
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="block space-y-1 text-body-sm">
          <span className="font-medium text-muted">Sovereign tranche</span>
          <select
            aria-label="Sovereign tranche"
            value={selectedBondId}
            onChange={(event) => {
              const nextId = event.target.value;
              selectedBondIdRef.current = nextId;
              setSelectedBondId(nextId);
              const nextTranche = overview.tranches.find((t) => t.bondId === nextId);
              if (nextTranche) {
                setUnits(computeInitialUnits(overview, nextTranche));
              }
              setConfirming(false);
              setNotice(null);
              setError(null);
            }}
            className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
          >
            {overview.tranches.map((tranche) => (
              <option key={tranche.bondId} value={tranche.bondId}>
                {formatPercent(tranche.couponRate, 2)} coupon ·{" "}
                {money(tranche.outstandingFaceLocal)} outstanding · matures in{" "}
                {tranche.remainingTurns}t
              </option>
            ))}
          </select>
        </label>

        {selectedTranche && (
          <div className="space-y-1 text-body-sm">
            <div className="flex items-center justify-between">
              <span className="font-medium text-muted">
                Units to retire (1 unit = {money(1_000)})
              </span>
              <span className="font-mono tabular-nums text-foreground">
                {formatCount(units)} / {formatCount(selectedTranche.totalUnits)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                aria-label="Units to retire"
                min={1}
                max={selectedTranche.totalUnits}
                step={1}
                value={units}
                onChange={(event) => {
                  const next = Math.max(
                    1,
                    Math.min(
                      selectedTranche.totalUnits,
                      Math.trunc(Number(event.target.value) || 1)
                    )
                  );
                  setUnits(next);
                  setConfirming(false);
                }}
                className="w-28 rounded-lg border border-card-border bg-background px-2.5 py-1.5 font-mono text-body tabular-nums text-foreground"
              />
              <div className="flex flex-wrap gap-1.5">
                {[0.25, 0.5, 1].map((share) => (
                  <button
                    key={share}
                    type="button"
                    onClick={() => {
                      setUnits(Math.max(1, Math.round(selectedTranche.totalUnits * share)));
                      setConfirming(false);
                    }}
                    className="rounded-md border border-card-border bg-card-muted px-2 py-1 text-body-sm text-foreground hover:border-primary"
                  >
                    {Math.round(share * 100)}%
                  </button>
                ))}
                {maxAffordableUnits > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setUnits(maxAffordableUnits);
                      setConfirming(false);
                    }}
                    className="rounded-md border border-card-border bg-card-muted px-2 py-1 text-body-sm text-foreground hover:border-primary"
                  >
                    Max
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {quote && (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-card-border bg-card-border sm:grid-cols-4">
          <div className="bg-card-muted p-3">
            <div className="text-body-sm text-muted">Total cash cost</div>
            <div className="font-mono text-body font-bold tabular-nums text-foreground">
              {money(quote.totalCashCostLocal)}
            </div>
            <div className="text-body-sm text-muted">
              {quote.callPremiumRate > 0 ? "+0.5% call + accrued" : "Par + accrued"}
            </div>
          </div>
          <div className="bg-card-muted p-3">
            <div className="text-body-sm text-muted">Annual interest saved</div>
            <div className="font-mono text-body font-bold tabular-nums text-success">
              {money(quote.annualInterestSavingsLocal)}/yr
            </div>
            <div className="text-body-sm text-muted">
              {money(quote.remainingInterestSavingsLocal)} over {quote.remainingTurns}t
            </div>
          </div>
          <div className="bg-card-muted p-3">
            <div className="text-body-sm text-muted">Post-buyback debt-to-GDP</div>
            <div className="font-mono text-body font-bold tabular-nums text-foreground">
              {formatPercent(quote.currentDebtToGdp * 100, 1)} →{" "}
              {formatPercent(quote.postBuybackDebtToGdp * 100, 1)}
            </div>
            <div className="text-body-sm text-muted">Debt {money(quote.postBuybackDebtLocal)}</div>
          </div>
          <div className="bg-card-muted p-3">
            <div className="text-body-sm text-muted">Post-buyback cash</div>
            <div
              className={`font-mono text-body font-bold tabular-nums ${
                quote.postBuybackCashLocal < quote.cashFloorLocal ? "text-error" : "text-foreground"
              }`}
            >
              {money(quote.postBuybackCashLocal)}
            </div>
            <div className="text-body-sm text-muted">Floor {money(quote.cashFloorLocal)}</div>
          </div>
        </div>
      )}

      {quoteResult && !quoteResult.ok && (
        <p role="alert" className="text-body-sm text-warning">
          {quoteResult.reason}
        </p>
      )}
      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-body-sm text-success">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        {!overview.canExecute ? (
          <p className="text-body-sm text-muted">
            Preview only — only the Finance Minister, Treasury Secretary, or Head of Government can
            authorize sovereign debt retirement.
          </p>
        ) : !confirming ? (
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => setConfirming(true)}
            className="rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted"
          >
            Preview &amp; retire debt
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canSubmit}
              onClick={handleConfirmBuyback}
              className="rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted"
            >
              {submitting ? "Settling buyback…" : "Confirm sovereign buyback"}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setConfirming(false)}
              className="rounded-lg border border-card-border bg-card px-3 py-2 text-body-sm text-muted hover:text-foreground"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
