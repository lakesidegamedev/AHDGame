"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import MergerReviewPanel from "@/components/corporation/MergerReviewPanel";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatCurrencyCodeAmount } from "@/lib/currency/formatCurrencyCodeAmount";
import {
  DenseSection,
  InlineStatus,
  SmallButton,
  TableScroll,
  Td,
  Th,
  useCorpMoney,
} from "./dense/DenseKit";
import { DealPreview } from "./deals/DealPreview";

interface DealSummary {
  offerId: string;
  acquirerCorporationId: string;
  acquirerName: string;
  targetCorporationId: string;
  targetName: string;
  sellerCorporationId?: string;
  sellerName?: string;
  initiatedBy?: "acquirer" | "seller";
  priceAnchor: number;
  targetValuationAnchor: number;
  status: string;
  expiresAtTurn: number;
  /** Absent on legacy merge offers and on pending seller-initiated subsidiary sales. */
  outcome?: "merge" | "subsidiary";
}

interface DealsResponse {
  enabled: boolean;
  /** Whether this world lets an acquirer keep the target as a subsidiary. */
  incoming: DealSummary[];
  outgoing: DealSummary[];
}

interface CorpSearchResult {
  id: string;
  name: string;
  ticker: string | null;
  countryId: string | null;
  nppRun?: boolean;
}

/** Offer over the server's estimated value, as a signed percent; null without a valuation. */
function premiumText(o: DealSummary): string | null {
  if (!(o.targetValuationAnchor > 0)) return null;
  const pct = (o.priceAnchor / o.targetValuationAnchor - 1) * 100;
  return `${pct >= 0 ? "+" : "-"}${Math.abs(pct).toFixed(1)}%`;
}

export default function DealsTab({
  corpId,
  isCeo,
  liquidCapital = 0,
  liquidCurrencyCode,
  countryId,
}: {
  corpId: string;
  isCeo: boolean;
  /** This corporation's cash, in its own currency. */
  liquidCapital?: number;
  liquidCurrencyCode?: string | null;
  countryId?: string | null;
}) {
  const t = useTranslations("corporations.deals");
  // Offer prices are stored as anchor values; show them in the viewer's
  // display currency, and take the typed offer in this corporation's currency.
  const { formatAmount } = useCurrency();
  const fmt = (anchor: number) => formatAmount(anchor);
  const outcomeLabel = (o: DealSummary) =>
    o.initiatedBy === "seller" && !o.outcome
      ? t("outcomeBuyerChooses")
      : o.outcome === "subsidiary"
        ? t("outcomeSubsidiary")
        : t("outcomeMerge");
  const money = useCorpMoney(liquidCurrencyCode, countryId);
  const [data, setData] = useState<DealsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saleOutcomes, setSaleOutcomes] = useState<Record<string, "subsidiary" | "merge">>({});

  // Propose form — smart name lookup for the target instead of a raw id.
  const [targetQuery, setTargetQuery] = useState("");
  const [targetResults, setTargetResults] = useState<CorpSearchResult[]>([]);
  const [targetSearching, setTargetSearching] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<CorpSearchResult | null>(null);
  const [price, setPrice] = useState("");
  const [keepAsSubsidiary, setKeepAsSubsidiary] = useState(false);
  const [proposeOpen, setProposeOpen] = useState(false);
  const [proposeBusy, setProposeBusy] = useState(false);
  const [proposeErr, setProposeErr] = useState("");
  const [proposeMsg, setProposeMsg] = useState("");

  const fetchDeals = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/deals`);
      const d = await res.json();
      if (!res.ok) {
        setErr(apiErrorText(d, "Failed to load deals"));
        setData(null);
      } else {
        setData(d);
      }
    } catch {
      setErr("Network error");
    } finally {
      setLoading(false);
    }
  }, [corpId]);

  useEffect(() => {
    if (isCeo) void fetchDeals();
  }, [fetchDeals, isCeo]);

  // Debounced corporation name search (reuses the player-run corp search;
  // excludes this corp). Skips while a target is already selected.
  useEffect(() => {
    if (selectedTarget || targetQuery.trim().length < 2) {
      setTargetResults([]);
      setTargetSearching(false);
      return;
    }
    setTargetSearching(true);
    const controller = new AbortController();
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/corporations/buyer-search?q=${encodeURIComponent(targetQuery.trim())}&exclude=${corpId}`,
          { signal: controller.signal }
        );
        if (res.ok) {
          const d = (await res.json()) as { results: CorpSearchResult[] };
          if (!controller.signal.aborted)
            setTargetResults((d.results ?? []).filter((r) => r.id !== corpId));
        }
      } catch {
        // ignore transient search errors
      } finally {
        if (!controller.signal.aborted) setTargetSearching(false);
      }
    }, 300);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [targetQuery, selectedTarget, corpId]);

  async function act(action: string, offerId: string, outcome?: "subsidiary" | "merge") {
    setBusyId(offerId);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, offerId, ...(outcome ? { outcome } : {}) }),
      });
      const d = await res.json();
      if (!res.ok) setErr(apiErrorText(d, "Action failed"));
      else await fetchDeals();
    } catch {
      setErr("Network error");
    } finally {
      setBusyId(null);
    }
  }

  async function propose(e: FormEvent) {
    e.preventDefault();
    if (!selectedTarget) {
      setProposeErr("Pick a corporation to acquire first.");
      return;
    }
    setProposeBusy(true);
    setProposeErr("");
    setProposeMsg("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "propose",
          targetCorporationId: selectedTarget.id,
          priceAnchor: money.toAnchor(Number(price)),
          outcome: keepAsSubsidiary ? "subsidiary" : "merge",
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        const minimumAnchor = d.details?.minimumPriceAnchor;
        const minimumLocal =
          typeof minimumAnchor === "number" ? minimumAnchor / money.toAnchor(1) : NaN;
        if (money.code && Number.isFinite(minimumLocal) && minimumLocal > 0) {
          const minimumOffer = Math.ceil(minimumLocal);
          const minimum = formatCurrencyCodeAmount(minimumOffer, money.code);
          const shortfall = Math.ceil(minimumOffer - liquidCapital);
          const message =
            shortfall > 0
              ? t("minimumOfferShortfall", {
                  minimum,
                  shortfall: formatCurrencyCodeAmount(shortfall, money.code),
                })
              : t("minimumOffer", { minimum });
          setProposeErr(apiErrorText({ ...d, error: message }, "Failed to send offer"));
        } else {
          setProposeErr(apiErrorText(d, "Failed to send offer"));
        }
      } else if (d.autoAccepted) {
        setProposeMsg(
          d.outcome === "subsidiary"
            ? `Acquired ${d.targetName ?? selectedTarget.name} as a subsidiary.`
            : `Acquired ${d.targetName ?? selectedTarget.name}.`
        );
        setSelectedTarget(null);
        setTargetQuery("");
        setPrice("");
        await fetchDeals();
      } else {
        setProposeMsg(`Offer sent to ${selectedTarget.name}.`);
        setSelectedTarget(null);
        setTargetQuery("");
        setPrice("");
        await fetchDeals();
      }
    } catch {
      setProposeErr("Network error");
    } finally {
      setProposeBusy(false);
    }
  }

  if (!isCeo) return null;
  if (loading) return <p className="text-body-sm text-muted">Loading deals.</p>;
  if (!data?.enabled) return null;

  const incomingAcquisitions = data.incoming.filter((o) => o.initiatedBy !== "seller");
  const incomingSubsidiarySales = data.incoming.filter((o) => o.initiatedBy === "seller");

  return (
    <div className="space-y-6">
      <InlineStatus message={err} tone="error" />

      {incomingSubsidiarySales.length > 0 && (
        <DenseSection title={t("subsidiarySalesReceived")}>
          <TableScroll>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th>{t("seller")}</Th>
                  <Th>{t("subsidiary")}</Th>
                  <Th>{t("howToAcquire")}</Th>
                  <Th align="right">{t("askingPrice")}</Th>
                  <Th align="right" title={t("estValueTitle")}>
                    {t("estValue")}
                  </Th>
                  <Th align="right">
                    <span className="sr-only">{t("actions")}</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {incomingSubsidiarySales.map((o) => {
                  const chosenOutcome = saleOutcomes[o.offerId] ?? "subsidiary";
                  return (
                    <tr key={o.offerId}>
                      <Td className="text-foreground">
                        {o.sellerName ?? t("parentCorporationFallback")}
                      </Td>
                      <Td className="text-foreground">{o.targetName}</Td>
                      <Td numeric={false}>
                        <select
                          aria-label={t("acquireAsAria", { target: o.targetName })}
                          value={chosenOutcome}
                          disabled={busyId === o.offerId}
                          onChange={(e) =>
                            setSaleOutcomes((prev) => ({
                              ...prev,
                              [o.offerId]: e.target.value === "merge" ? "merge" : "subsidiary",
                            }))
                          }
                          className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground"
                        >
                          <option value="subsidiary">{t("outcomeSubsidiary")}</option>
                          <option value="merge">{t("outcomeMerge")}</option>
                        </select>
                      </Td>
                      <Td align="right">{fmt(o.priceAnchor)}</Td>
                      <Td align="right" className="text-muted">
                        {fmt(o.targetValuationAnchor)}
                      </Td>
                      <Td align="right" numeric={false}>
                        <span className="inline-flex gap-1.5">
                          <SmallButton
                            tone="primary"
                            onClick={() => {
                              const seller = o.sellerName ?? t("parentCorporationFallback");
                              if (
                                confirm(
                                  chosenOutcome === "subsidiary"
                                    ? t("confirmBuySubsidiary", {
                                        target: o.targetName,
                                        seller,
                                        price: fmt(o.priceAnchor),
                                      })
                                    : t("confirmBuyMerge", {
                                        target: o.targetName,
                                        seller,
                                        price: fmt(o.priceAnchor),
                                      })
                                )
                              )
                                void act("accept", o.offerId, chosenOutcome);
                            }}
                            disabled={busyId === o.offerId}
                          >
                            {busyId === o.offerId ? t("working") : t("accept")}
                          </SmallButton>
                          <SmallButton
                            onClick={() => void act("reject", o.offerId)}
                            disabled={busyId === o.offerId}
                          >
                            {t("reject")}
                          </SmallButton>
                        </span>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        </DenseSection>
      )}

      <DenseSection title="Offers to acquire this corporation">
        {incomingAcquisitions.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">No incoming offers.</p>
        ) : (
          <TableScroll>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th>Acquirer</Th>
                  <Th>Outcome</Th>
                  <Th align="right">Offer</Th>
                  <Th align="right" title="This corporation's estimated value.">
                    Est. value
                  </Th>
                  <Th align="right">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {incomingAcquisitions.map((o) => (
                  <tr key={o.offerId}>
                    <Td className="text-foreground">{o.acquirerName}</Td>
                    <Td className="text-muted">{outcomeLabel(o)}</Td>
                    <Td align="right">{fmt(o.priceAnchor)}</Td>
                    <Td align="right" className="text-muted">
                      {fmt(o.targetValuationAnchor)}
                    </Td>
                    <Td align="right" numeric={false}>
                      <span className="inline-flex gap-1.5">
                        <SmallButton
                          tone="primary"
                          onClick={() => {
                            if (
                              confirm(
                                o.outcome === "subsidiary"
                                  ? `Accept ${o.acquirerName}'s offer of ${fmt(
                                      o.priceAnchor
                                    )}? Your corporation stays as it is, with its sectors, cash and management, but ${
                                      o.acquirerName
                                    } becomes its only shareholder and your current shareholders are paid out.`
                                  : `Accept ${o.acquirerName}'s offer of ${fmt(
                                      o.priceAnchor
                                    )}? Your corporation will be absorbed into theirs and shareholders paid out.`
                              )
                            )
                              void act("accept", o.offerId);
                          }}
                          disabled={busyId === o.offerId}
                        >
                          {busyId === o.offerId ? "Working" : "Accept"}
                        </SmallButton>
                        <SmallButton
                          onClick={() => void act("reject", o.offerId)}
                          disabled={busyId === o.offerId}
                        >
                          Reject
                        </SmallButton>
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </DenseSection>

      <DenseSection title="Your outgoing offers">
        {!data || data.outgoing.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">No outgoing offers.</p>
        ) : (
          <TableScroll>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th>Target</Th>
                  <Th>Outcome</Th>
                  <Th align="right">Offer</Th>
                  <Th align="right" title="The offer over the target's estimated value.">
                    Premium
                  </Th>
                  <Th align="right">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {data.outgoing.map((o) => (
                  <tr key={o.offerId}>
                    <Td className="text-foreground">
                      {o.initiatedBy === "seller"
                        ? t("outgoingSellTarget", {
                            target: o.targetName,
                            buyer: o.acquirerName,
                          })
                        : o.targetName}
                    </Td>
                    <Td className="text-muted">{outcomeLabel(o)}</Td>
                    <Td align="right">{fmt(o.priceAnchor)}</Td>
                    <Td align="right" className="text-muted">
                      {premiumText(o) ?? ""}
                    </Td>
                    <Td align="right" numeric={false}>
                      <SmallButton
                        onClick={() => void act("withdraw", o.offerId)}
                        disabled={busyId === o.offerId}
                      >
                        {busyId === o.offerId ? "Working" : "Withdraw"}
                      </SmallButton>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </DenseSection>

      <DenseSection
        title="Make an acquisition offer"
        help="Buy another corporation outright. Merge folds its sectors and cash into yours (target must have no bonds or shareholdings). Keep as subsidiary leaves the target running as a wholly-owned subsidiary. AI-run private companies accept at or above fair value plus 10%. State-owned firms cannot be acquired."
        actions={
          <SmallButton
            tone={proposeOpen ? "default" : "primary"}
            aria-expanded={proposeOpen}
            onClick={() => setProposeOpen((prev) => !prev)}
          >
            {proposeOpen ? "Close" : "Propose acquisition"}
          </SmallButton>
        }
      >
        {proposeOpen && (
          <div className="space-y-2 py-1">
            <form onSubmit={propose} className="flex flex-wrap items-center gap-1.5">
              {selectedTarget ? (
                <span className="inline-flex h-7 items-center gap-2 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2 text-body-sm text-foreground">
                  {selectedTarget.name}
                  {selectedTarget.ticker ? (
                    <span className="text-body-sm text-muted">{selectedTarget.ticker}</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setSelectedTarget(null)}
                    className="text-body-sm text-muted underline underline-offset-2 hover:text-foreground"
                  >
                    Change
                  </button>
                </span>
              ) : (
                <span className="relative">
                  <input
                    type="text"
                    value={targetQuery}
                    onChange={(e) => setTargetQuery(e.target.value)}
                    placeholder="Search by name or ticker"
                    aria-label="Target corporation"
                    className="h-7 w-full max-w-64 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
                  />
                  {targetResults.length > 0 && (
                    <ul className="absolute left-0 top-8 z-20 max-h-56 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card shadow-lg">
                      {targetResults.map((r) => (
                        <li key={r.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedTarget(r);
                              setTargetResults([]);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left text-body-sm text-foreground hover:bg-card-elevated"
                          >
                            <span className="truncate">
                              {r.name}
                              {r.nppRun ? (
                                <span className="ml-1 text-body-sm text-muted">AI-run</span>
                              ) : null}
                            </span>
                            <span className="shrink-0 text-body-sm text-muted">
                              {[r.countryId, r.ticker].filter(Boolean).join(" ")}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </span>
              )}
              <label className="flex items-center gap-1.5 text-body-sm text-muted">
                {money.code ? `Offer, ${money.code}` : "Offer"}
                <input
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  type="number"
                  min="1"
                  aria-label="Offer price"
                  className="h-7 w-36 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
                  required
                />
              </label>
              <fieldset
                className="flex items-center gap-3 text-body-sm text-muted"
                aria-label="Acquisition outcome"
              >
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    name="acquisition-outcome"
                    checked={!keepAsSubsidiary}
                    onChange={() => setKeepAsSubsidiary(false)}
                  />
                  Merge
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    name="acquisition-outcome"
                    checked={keepAsSubsidiary}
                    onChange={() => setKeepAsSubsidiary(true)}
                  />
                  Keep as subsidiary
                </label>
              </fieldset>
              <SmallButton tone="primary" type="submit" disabled={proposeBusy || !selectedTarget}>
                {proposeBusy ? "Sending" : "Send offer"}
              </SmallButton>
            </form>
            {!selectedTarget &&
              !targetSearching &&
              targetQuery.trim().length >= 2 &&
              targetResults.length === 0 && (
                <p className="text-body-sm text-muted">
                  No eligible corporations found. Only player-run and AI-run private companies can
                  be targets.
                </p>
              )}
            {selectedTarget && (
              <DealPreview
                key={selectedTarget.id}
                targetId={selectedTarget.id}
                targetName={selectedTarget.name}
                offerLocal={price.trim() !== "" && Number(price) > 0 ? Number(price) : null}
                cashLocal={liquidCapital}
                fmtLocal={(amount) =>
                  money.code ? formatCurrencyCodeAmount(amount, money.code) : money.fmt(amount)
                }
              />
            )}
            <InlineStatus message={proposeErr} tone="error" />
            <InlineStatus message={proposeMsg} tone="success" />
          </div>
        )}
      </DenseSection>
      <MergerReviewPanel />
    </div>
  );
}
