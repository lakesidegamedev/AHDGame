"use client";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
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
  const t = useTranslations("corporations.group.sellModal");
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
      <ModalShell title={t("title")} onClose={onClose}>
        <p className="text-body-sm text-muted">{t("noFormalized")}</p>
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
    ? t("activeTransitionBlock")
    : !selectedBuyer
      ? t("chooseBuyerBlock")
      : !(priceAnchor > 0)
        ? t("positivePriceBlock")
        : belowFloor
          ? t("belowFloorBlock", { floor: formatAmount(activeQuote.minimumPriceAnchor) })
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
        setLocalError(apiErrorText(payload, t("sendFailed")));
        return;
      }
      await onCreated();
      onClose();
    } catch {
      setLocalError(t("networkError"));
    } finally {
      setSubmitting(false);
    }
  }

  const disabled = outerBusy || submitting;

  return (
    <ModalShell title={t("title")} maxWidth="max-w-xl" onClose={onClose}>
      <p className="text-body-sm text-muted">{t("intro")}</p>

      <label className="block space-y-1 text-body-sm">
        <span className="font-semibold uppercase tracking-[0.08em] text-muted">
          {t("subsidiaryLabel")}
        </span>
        <select
          className={INPUT}
          aria-label={t("subsidiaryAria")}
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
              {t("subsidiaryOption", {
                name: s.name,
                equity: formatPercent(
                  s.parentEquityPct ?? s.parentControl?.votingPercent ?? 100,
                  1
                ),
              })}
            </option>
          ))}
        </select>
      </label>

      <div className="space-y-1 text-body-sm">
        <span className="block font-semibold uppercase tracking-[0.08em] text-muted">
          {t("buyerLabel")}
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
              {t("change")}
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
              placeholder={t("buyerPlaceholder")}
              aria-label={t("buyerAria")}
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
              <p className="mt-1 text-body-sm text-muted">{t("noMatchingBuyers")}</p>
            )}
          </div>
        )}
      </div>

      <label className="block space-y-1 text-body-sm">
        <span className="font-semibold uppercase tracking-[0.08em] text-muted">
          {money.code ? t("askingPriceWithCode", { code: money.code }) : t("askingPrice")}
        </span>
        <input
          type="number"
          min="1"
          step="1"
          aria-label={t("askingPrice")}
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
          <dt className="text-muted">{t("estimatedValuation")}</dt>
          <dd className="font-mono tabular-nums">
            {quoteLoading
              ? t("loading")
              : activeQuote
                ? formatAmount(activeQuote.valuationAnchor)
                : t("unavailable")}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">{t("minimumFloor")}</dt>
          <dd className="font-mono tabular-nums">
            {quoteLoading
              ? t("loading")
              : activeQuote
                ? formatAmount(activeQuote.minimumPriceAnchor)
                : t("unavailable")}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">
            {t("parentProceeds", { equity: formatPercent(parentEquityPct, 1) })}
          </dt>
          <dd className="font-mono font-semibold tabular-nums">
            {formatAmount(proceeds.parentProceedsAnchor)}
          </dd>
        </div>
        {proceeds.minorityPayoutAnchor > 0 && (
          <div className="flex justify-between py-1.5">
            <dt className="text-muted">
              {t("minorityPayout", { equity: formatPercent(100 - parentEquityPct, 1) })}
            </dt>
            <dd className="font-mono tabular-nums">
              {formatAmount(proceeds.minorityPayoutAnchor)}
            </dd>
          </div>
        )}
        <div className="flex justify-between py-1.5 font-semibold">
          <dt>{t("totalSalePrice")}</dt>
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
          {t("cancel")}
        </button>
        <button
          type="button"
          disabled={disabled || Boolean(blocked)}
          onClick={() => void submit()}
          className={BTN_PRIMARY}
        >
          {submitting ? t("sending") : t("sendOffer")}
        </button>
      </div>
    </ModalShell>
  );
}
