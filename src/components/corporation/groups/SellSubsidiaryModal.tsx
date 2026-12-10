"use client";
import { useEffect, useMemo, useState } from "react";
import { apiErrorText } from "@/lib/errors/catalog";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatPercent } from "@/lib/ui/numbers";
import { estimateSubsidiarySaleProceeds } from "@/lib/corporations/commands/acquisitions/rules/subsidiarySale";
import { useCorpMoney } from "../dense/DenseKit";
import type { GroupManagementView } from "./useGroupManagement";
import { BTN_PRIMARY, BTN_SECONDARY, INPUT, ModalShell } from "./RestructureModalShell";

interface BuyerOption {
  id: string;
  name: string;
  ticker: string | null;
  countryId: string | null;
}

interface SaleQuote {
  targetId: string;
  targetName: string;
  valuationAnchor: number;
  minimumPriceAnchor: number;
}

export function SellSubsidiaryModal({
  data,
  initialTargetId,
  busy: outerBusy,
  onClose,
  onCreated,
}: {
  data: GroupManagementView;
  initialTargetId?: string;
  busy: boolean;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const { formatAmount } = useCurrency();
  const money = useCorpMoney(data.parentCurrencyCode ?? null, data.parentCountryId ?? null);
  const formalizedSubs = useMemo(
    () => data.members.filter((m) => !m.isRoot && m.isFormalized !== false),
    [data.members]
  );
  const defaultTargetId =
    (initialTargetId && formalizedSubs.find((s) => s.id === initialTargetId)?.id) ??
    formalizedSubs[0]?.id ??
    "";

  const [targetId, setTargetId] = useState(defaultTargetId);
  const [buyerQuery, setBuyerQuery] = useState("");
  const [buyerResults, setBuyerResults] = useState<BuyerOption[]>([]);
  const [buyerSearching, setBuyerSearching] = useState(false);
  const [selectedBuyer, setSelectedBuyer] = useState<BuyerOption | null>(null);
  const [priceLocal, setPriceLocal] = useState("");
  const [quote, setQuote] = useState<SaleQuote | null>(null);
  const [quoteFailedTarget, setQuoteFailedTarget] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState("");

  const targetCorp = formalizedSubs.find((m) => m.id === targetId);
  const excludeIds = useMemo(() => data.members.map((m) => m.id).join(","), [data.members]);
  const activeQuote = quote?.targetId === targetId ? quote : null;
  const quoteLoading = Boolean(targetId) && !activeQuote && quoteFailedTarget !== targetId;

  useEffect(() => {
    if (!targetId) return;
    const controller = new AbortController();
    fetch(`/api/corporations/${data.rootId}/deals?quoteTarget=${encodeURIComponent(targetId)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load sale floor.");
        const payload = (await res.json()) as SaleQuote;
        if (!controller.signal.aborted) {
          setQuoteFailedTarget(null);
          setQuote(payload);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setQuoteFailedTarget(targetId);
        }
      });
    return () => controller.abort();
  }, [data.rootId, targetId]);

  useEffect(() => {
    if (selectedBuyer || buyerQuery.trim().length < 2) return;
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      setBuyerSearching(true);
      try {
        const res = await fetch(
          `/api/corporations/buyer-search?q=${encodeURIComponent(
            buyerQuery.trim()
          )}&exclude=${encodeURIComponent(excludeIds)}&playerOnly=true&excludeSubsidiaries=true`,
          { signal: controller.signal }
        );
        if (res.ok && !controller.signal.aborted) {
          const payload = (await res.json()) as { results: BuyerOption[] };
          const groupSet = new Set(data.members.map((m) => m.id));
          setBuyerResults((payload.results ?? []).filter((r) => !groupSet.has(r.id)));
        }
      } catch {
        // ignore transient search errors
      } finally {
        if (!controller.signal.aborted) setBuyerSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [buyerQuery, selectedBuyer, excludeIds, data.members]);

  if (!targetCorp) {
    return (
      <ModalShell title="Sell subsidiary" onClose={onClose}>
        <p className="text-body-sm text-muted">
          Formalize a subsidiary before offering it for sale to another player corporation.
        </p>
      </ModalShell>
    );
  }

  const inActiveTransition = (data.pendingTransitions ?? []).some(
    (tr) => tr.fromCorpId === targetCorp.id || tr.toCorpId === targetCorp.id
  );
  const parsedLocal = Number(priceLocal);
  const priceAnchor =
    priceLocal.trim() !== "" && Number.isFinite(parsedLocal) && parsedLocal > 0
      ? Math.round(money.toAnchor(parsedLocal))
      : 0;
  const parentEquityPct =
    typeof targetCorp.parentEquityPct === "number"
      ? targetCorp.parentEquityPct
      : (targetCorp.parentControl?.votingPercent ?? 100);
  const proceeds = estimateSubsidiarySaleProceeds({
    priceAnchor,
    parentOwnershipPct: parentEquityPct,
  });
  const belowFloor =
    activeQuote != null && priceAnchor > 0 && priceAnchor < activeQuote.minimumPriceAnchor;

  const blocked = inActiveTransition
    ? "Finish or cancel this subsidiary's active merger or sector transfer before selling it."
    : !selectedBuyer
      ? "Choose a player-run buyer corporation."
      : !(priceAnchor > 0)
        ? "Enter a positive sale price."
        : belowFloor
          ? `Price must be at least ${formatAmount(activeQuote.minimumPriceAnchor)} to cover net assets.`
          : null;

  async function submit() {
    if (blocked || !selectedBuyer || !targetCorp) return;
    setSubmitting(true);
    setLocalError("");
    try {
      const res = await fetch(`/api/corporations/${data.rootId}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "sell_subsidiary",
          targetCorporationId: targetCorp.id,
          buyerCorporationId: selectedBuyer.id,
          priceAnchor,
        }),
      });
      const payload = await res.json();
      if (!res.ok) {
        setLocalError(apiErrorText(payload, "Failed to send subsidiary sale offer."));
        return;
      }
      await onCreated();
      onClose();
    } catch {
      setLocalError("Network error while sending subsidiary sale offer.");
    } finally {
      setSubmitting(false);
    }
  }

  const disabled = outerBusy || submitting;

  return (
    <ModalShell title="Sell subsidiary" maxWidth="max-w-xl" onClose={onClose}>
      <p className="text-body-sm text-muted">
        Offer a formalized subsidiary for sale to another active player-run corporation. If the
        buyer accepts in their Deals tab, they choose whether to keep it as a subsidiary or merge
        it, and all shareholders are paid pro rata at the agreed price.
      </p>

      <label className="block space-y-1 text-body-sm">
        <span className="font-semibold uppercase tracking-[0.08em] text-muted">Subsidiary</span>
        <select
          className={INPUT}
          aria-label="Subsidiary to sell"
          value={targetId}
          disabled={disabled}
          onChange={(e) => {
            setTargetId(e.target.value);
            setQuoteFailedTarget(null);
            setLocalError("");
          }}
        >
          {formalizedSubs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} (
              {formatPercent(s.parentEquityPct ?? s.parentControl?.votingPercent ?? 100, 1)} equity)
            </option>
          ))}
        </select>
      </label>

      <div className="space-y-1 text-body-sm">
        <span className="block font-semibold uppercase tracking-[0.08em] text-muted">
          Buyer corporation (player-run only)
        </span>
        {selectedBuyer ? (
          <div className="flex items-center justify-between rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card px-2.5 py-1.5">
            <span className="text-foreground">
              {selectedBuyer.name}
              {selectedBuyer.countryId ? (
                <span className="ml-1.5 text-muted">({selectedBuyer.countryId})</span>
              ) : null}
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setSelectedBuyer(null);
                setBuyerQuery("");
              }}
              className="text-body-sm text-muted underline underline-offset-2 hover:text-foreground"
            >
              Change
            </button>
          </div>
        ) : (
          <div className="relative">
            <input
              type="text"
              value={buyerQuery}
              disabled={disabled}
              onChange={(e) => {
                const next = e.target.value;
                setBuyerQuery(next);
                if (next.trim().length < 2) {
                  setBuyerResults([]);
                  setBuyerSearching(false);
                }
              }}
              placeholder="Search player-run corporations"
              aria-label="Buyer corporation"
              className={INPUT}
            />
            {buyerResults.length > 0 && (
              <ul className="absolute left-0 top-9 z-20 max-h-52 w-full overflow-y-auto rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card shadow-lg">
                {buyerResults.map((b) => (
                  <li key={b.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBuyer(b);
                        setBuyerResults([]);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-body-sm text-foreground hover:bg-card-elevated"
                    >
                      <span className="truncate">{b.name}</span>
                      <span className="shrink-0 text-muted">
                        {[b.countryId, b.ticker].filter(Boolean).join(" ")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!buyerSearching && buyerQuery.trim().length >= 2 && buyerResults.length === 0 && (
              <p className="mt-1 text-body-sm text-muted">
                No eligible independent player-run corporations matched.
              </p>
            )}
          </div>
        )}
      </div>

      <label className="block space-y-1 text-body-sm">
        <span className="font-semibold uppercase tracking-[0.08em] text-muted">
          {money.code ? `Asking price (${money.code})` : "Asking price"}
        </span>
        <input
          type="number"
          min="1"
          step="1"
          aria-label="Asking price"
          value={priceLocal}
          disabled={disabled}
          onChange={(e) => {
            setPriceLocal(e.target.value);
            setLocalError("");
          }}
          className={`${INPUT} font-mono tabular-nums`}
        />
      </label>

      <dl className="divide-y divide-card-border/60 border-t border-card-border pt-2 text-body-sm">
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Estimated valuation</dt>
          <dd className="font-mono tabular-nums">
            {quoteLoading
              ? "Loading..."
              : activeQuote
                ? formatAmount(activeQuote.valuationAnchor)
                : "Unavailable"}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Minimum net-asset floor</dt>
          <dd className="font-mono tabular-nums">
            {quoteLoading
              ? "Loading..."
              : activeQuote
                ? formatAmount(activeQuote.minimumPriceAnchor)
                : "Unavailable"}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Parent proceeds ({formatPercent(parentEquityPct, 1)})</dt>
          <dd className="font-mono font-semibold tabular-nums">
            {formatAmount(proceeds.parentProceedsAnchor)}
          </dd>
        </div>
        {proceeds.minorityPayoutAnchor > 0 && (
          <div className="flex justify-between py-1.5">
            <dt className="text-muted">
              Minority and public float payout ({formatPercent(100 - parentEquityPct, 1)})
            </dt>
            <dd className="font-mono tabular-nums">
              {formatAmount(proceeds.minorityPayoutAnchor)}
            </dd>
          </div>
        )}
        <div className="flex justify-between py-1.5 font-semibold">
          <dt>Total sale price</dt>
          <dd className={`font-mono tabular-nums ${belowFloor ? "text-error" : ""}`}>
            {formatAmount(proceeds.totalPriceAnchor)}
          </dd>
        </div>
      </dl>

      {(localError || (blocked && (inActiveTransition || belowFloor))) && (
        <p role="alert" className="text-body-sm text-error">
          {localError || blocked}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className={BTN_SECONDARY}>
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled || Boolean(blocked)}
          onClick={() => void submit()}
          className={BTN_PRIMARY}
        >
          {submitting ? "Sending..." : "Send sale offer"}
        </button>
      </div>
    </ModalShell>
  );
}
