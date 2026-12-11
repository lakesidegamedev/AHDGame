"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  COMMODITY_TYPES,
  COMMODITY_LABELS,
  COMMODITY_UNITS,
  type CommodityType,
} from "@/lib/constants/commodities";
import {
  CONTRACT_SHORTFALL_PENALTY,
  SUPPLY_AGREEMENT_DURATION_MAX_TURNS,
  SUPPLY_AGREEMENT_DURATION_MIN_TURNS,
} from "@/lib/db/types/supplyAgreement";
import { useToast } from "@/contexts/ToastContext";
import { useCurrency } from "@/contexts/CurrencyContext";
import { supplyAgreementRequiresState } from "@/lib/market/commodityMarketScope";
import { apiErrorText } from "@/lib/errors/catalog";
import { fixedPriceBounds } from "@/lib/corporations/supplyExchange/rules/contractPricing";
import {
  negotiateDraftFromSearch,
  type NegotiateDraft,
} from "@/lib/corporations/supplyExchange/negotiateLink";
import { sortByRegionLabel } from "@/lib/regionOptions";
import {
  ContractPriceFields,
  defaultPriceValue,
  priceRequestFields,
  type ContractPriceValue,
} from "./ContractPriceFields";
import { agreementDeliveryStatus } from "@/lib/corporations/supplyExchange/rules/deliveryStatus";
import { pillClass } from "@/components/ui/selectedState";

interface SupplyAgreement {
  _id: string;
  supplierCorpId: string;
  supplierCorpName?: string;
  supplierCorpTicker?: string | null;
  buyerCorpId: string;
  buyerCorpName?: string;
  buyerCorpTicker?: string | null;
  commodity: CommodityType;
  /** State a local service contract is fulfilled from; absent on corporation-wide contracts. */
  stateId?: string;
  volumeCap: number;
  pricePremium: number;
  /** Absent on an older agreement, which adds a bonus or discount on the input price. */
  priceMode?: "fixed" | "indexed";
  fixedUnitPrice?: number;
  exclusive: boolean;
  durationTurns?: number;
  status: "pending" | "active" | "cancelling" | "cancelled";
  expiresAtTurn?: number;
  cancelEffectiveTurn?: number;
  /** Turns of notice a one-sided cancellation would take now (active contracts only). */
  cancelNoticeTurns?: number;
  proposedByCorpId: string;
  currentOffer?: SupplyAgreementOffer;
  offers?: SupplyAgreementOffer[];
  lastDeliveryTurn?: number;
  lastDeliveredUnits?: number;
  /** "funded" when the last delivery is what the market sold from supplier to buyer. */
  lastDeliveryBasis?: "funded";
  /** Buyer demand the last delivery was allocated against. */
  lastBuyerConsumptionUnits?: number;
  /** #1147: what the last settlement charged for, and the ceiling it used. */
  lastShortfallUnits?: number;
  lastAchievableUnits?: number;
  lastCreditedProductionUnits?: number;
  lastShortfallPenaltyAnchor?: number;
  lastSupplierCashDelta?: number;
  lastSupplierCashCurrency?: string;
  lastBuyerCashDelta?: number;
  lastBuyerCashCurrency?: string;
  lastUnpaidSettlementAnchor?: number;
}

interface SupplyAgreementOffer {
  revision: number;
  proposedByCorpId: string;
  volumeCap: number;
  pricePremium: number;
  priceMode?: "fixed" | "indexed";
  fixedUnitPrice?: number;
  exclusive: boolean;
  durationTurns?: number;
  proposedAt?: string;
}

interface CapacitySnapshot {
  currentCapacityUnits: number;
  maxContractUnits: number;
  achievableUnits: number | null;
}

interface StateCapacitySnapshot extends CapacitySnapshot {
  stateName: string;
}

interface CorpSearchResult {
  id: string;
  name: string;
  ticker: string | null;
  /** Home country of the buyer, shown so foreign counterparties are legible. */
  countryId: string | null;
}

interface CounterDraft {
  volumeCap: string;
  price: ContractPriceValue;
  exclusive: boolean;
  durationTurns: string;
}

const SHORTFALL_PENALTY_PCT = Math.round(CONTRACT_SHORTFALL_PENALTY * 100);
const MIN_DURATION_TURNS = SUPPLY_AGREEMENT_DURATION_MIN_TURNS;
const MAX_DURATION_TURNS = SUPPLY_AGREEMENT_DURATION_MAX_TURNS;
const AGREEMENT_COMMODITIES = COMMODITY_TYPES;

/** Fraction premium to signed percent string, e.g. 0.2 to "+20%", -0.1 to "−10%". */
function fmtPremium(fraction: number): string {
  const pct = Math.round(fraction * 100);
  if (pct === 0) return "at market";
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}

const STATUS_STYLES: Record<SupplyAgreement["status"], string> = {
  pending: "text-warning",
  active: "text-success",
  cancelling: "text-warning",
  cancelled: "text-muted",
};

/**
 * CEO-only panel for private supply agreements: bilateral off-market commodity
 * negotiations. Either CEO can open a deal, respond with a counter-offer, and
 * review the retained offer history. Gated upstream on `supplyAgreementsEnabled`.
 */
export default function SupplyAgreementsSection({
  corpId,
}: {
  corpId: string;
  /** Home country of the corp. Retained for call-site compatibility; the buyer search is global and no longer scopes by it. */
  countryId?: string;
}) {
  const { showToast } = useToast();
  const { formatAmount } = useCurrency();
  const locale = useLocale();
  const t = useTranslations("corporations.supplyAgreements");
  const [agreements, setAgreements] = useState<SupplyAgreement[]>([]);
  const [capacityByState, setCapacityByState] = useState<
    Partial<Record<CommodityType, Record<string, StateCapacitySnapshot>>>
  >({});
  const [stateId, setStateId] = useState("");
  /** States where this corporation's own plants use each local service; absent before plants. */
  const [buyerStatesByCommodity, setBuyerStatesByCommodity] = useState<
    Partial<Record<CommodityType, Array<{ id: string; name: string }>>> | undefined
  >(undefined);
  const [capacityByCommodity, setCapacityByCommodity] = useState<
    Partial<Record<CommodityType, CapacitySnapshot>>
  >({});
  const [contractReferencePrices, setContractReferencePrices] = useState<
    Partial<Record<CommodityType, number>>
  >({});
  const [contractMarketPrices, setContractMarketPrices] = useState<
    Partial<Record<CommodityType, number>>
  >({});
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const [counterOpenId, setCounterOpenId] = useState<string | null>(null);
  const [counterDrafts, setCounterDrafts] = useState<Record<string, CounterDraft>>({});

  // Opening-offer form state
  const [proposalRole, setProposalRole] = useState<"supplier" | "buyer">("supplier");
  const [buyerQuery, setBuyerQuery] = useState("");
  const [buyerResults, setBuyerResults] = useState<CorpSearchResult[]>([]);
  const [selectedBuyer, setSelectedBuyer] = useState<CorpSearchResult | null>(null);
  const [commodity, setCommodity] = useState<CommodityType>(
    AGREEMENT_COMMODITIES[0] ?? COMMODITY_TYPES[0]
  );
  const [volumeCap, setVolumeCap] = useState("");
  const [priceValue, setPriceValue] = useState<ContractPriceValue>({
    priceMode: "fixed",
    percent: 0,
    fixedPrice: "",
  });
  const [exclusive, setExclusive] = useState(false);
  const [durationTurns, setDurationTurns] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const marketForCommodity = contractMarketPrices[commodity];
  // A new commodity restarts the set price at today's market; with no market
  // price there is nothing to fix a price against, so offer the percentage.
  useEffect(() => {
    if (loading) return;
    setPriceValue((value) => {
      const next = defaultPriceValue(marketForCommodity);
      if (value.priceMode === "indexed" && next.priceMode === "fixed") {
        return { ...value, fixedPrice: next.fixedPrice };
      }
      return {
        ...value,
        priceMode: next.priceMode === "indexed" ? "indexed" : value.priceMode,
        fixedPrice: next.fixedPrice,
      };
    });
  }, [commodity, marketForCommodity, loading]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/corporations/${corpId}/supply-agreements`);
      if (res.ok) {
        const data = (await res.json()) as {
          agreements: SupplyAgreement[];
          contractReferencePrices?: Partial<Record<CommodityType, number>>;
          contractMarketPrices?: Partial<Record<CommodityType, number>>;
          capacityByCommodity?: Partial<Record<CommodityType, CapacitySnapshot>>;
          capacityByState?: Partial<Record<CommodityType, Record<string, StateCapacitySnapshot>>>;
          buyerStatesByCommodity?: Partial<
            Record<CommodityType, Array<{ id: string; name: string }>>
          >;
        };
        setAgreements(data.agreements ?? []);
        setContractReferencePrices(data.contractReferencePrices ?? {});
        setContractMarketPrices(data.contractMarketPrices ?? {});
        setCapacityByCommodity(data.capacityByCommodity ?? {});
        setCapacityByState(data.capacityByState ?? {});
        setBuyerStatesByCommodity(data.buyerStatesByCommodity);
      }
    } catch {
      // ignore — render empty state
    } finally {
      setLoading(false);
    }
  }, [corpId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Opens the proposal form as the counterparty of a listing, from the board
  // here or from the Negotiate link on the public offers page.
  const openResponse = useCallback(
    (listing: NegotiateDraft) => {
      setProposalRole(listing.side === "sell" ? "buyer" : "supplier");
      setSelectedBuyer({
        id: listing.corporationId,
        name: listing.corporationName,
        ticker: null,
        countryId: null,
      });
      setCommodity(listing.commodity);
      setStateId(listing.stateId ?? "");
      setVolumeCap(String(listing.volumeCap));
      setPriceValue({
        priceMode: "indexed",
        percent: Math.round(listing.pricePremium * 100),
        fixedPrice: "",
      });
      setDurationTurns(listing.durationTurns != null ? String(listing.durationTurns) : "");
      setExclusive(false);
      setShowForm(true);
      window.setTimeout(
        () =>
          document
            .getElementById(`supply-proposal-${corpId}`)
            ?.scrollIntoView({ behavior: "smooth", block: "start" }),
        0
      );
    },
    [corpId]
  );

  useEffect(() => {
    const draft = negotiateDraftFromSearch(window.location.search);
    if (draft) openResponse(draft);
  }, [openResponse]);

  // Debounced buyer search for player-run private corps across all countries, so
  // the supplier can contract with a foreign player-owned corp (#106).
  useEffect(() => {
    if (selectedBuyer || buyerQuery.trim().length < 2) {
      setBuyerResults([]);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/corporations/buyer-search?q=${encodeURIComponent(buyerQuery.trim())}&exclude=${corpId}`
        );
        if (res.ok) {
          const data = (await res.json()) as { results: CorpSearchResult[] };
          setBuyerResults((data.results ?? []).filter((r) => r.id !== corpId));
        }
      } catch {
        // ignore
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [buyerQuery, selectedBuyer, corpId]);

  async function handleAction(
    agreementId: string,
    body: { action: "accept"; reviewedRevision: number } | { action: "cancel" }
  ) {
    setBusyId(agreementId);
    try {
      const res = await fetch(`/api/corporations/${corpId}/supply-agreements/${agreementId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showToast(
          body.action === "accept"
            ? t("negotiation.offerAccepted")
            : typeof data.message === "string"
              ? data.message
              : t("negotiation.agreementCancelled"),
          "success"
        );
        await load();
      } else {
        showToast(apiErrorText(data, "Action failed"), "error");
      }
    } catch {
      showToast("Network error", "error");
    } finally {
      setBusyId(null);
    }
  }

  function a_commodity(agreementId: string): CommodityType {
    return agreements.find((x) => x._id === agreementId)?.commodity ?? commodity;
  }

  /** Plain refusal for a price option the server would reject, or null. */
  function priceValueError(value: ContractPriceValue | undefined, market: number | undefined) {
    if (!value) return null;
    if (value.priceMode === "indexed") return null;
    if (!(typeof market === "number" && market > 0)) return t("priceModes.needMarket");
    const { min, max } = fixedPriceBounds(market);
    const price = Number(value.fixedPrice);
    if (!Number.isFinite(price) || price < min || price > max) {
      return t("priceModes.fixedRange", { low: formatAnchor(min), high: formatAnchor(max) });
    }
    return null;
  }

  function openCounter(a: SupplyAgreement) {
    const offer = a.currentOffer ?? a.offers?.[a.offers.length - 1];
    const offerDuration = offer?.durationTurns ?? a.durationTurns;
    setCounterOpenId(a._id);
    setCounterDrafts((current) => ({
      ...current,
      [a._id]: {
        volumeCap: String(offer?.volumeCap ?? a.volumeCap),
        price: {
          priceMode: offer?.priceMode ?? a.priceMode ?? "indexed",
          percent: Math.round((offer?.pricePremium ?? a.pricePremium) * 100),
          fixedPrice: String(offer?.fixedUnitPrice ?? a.fixedUnitPrice ?? ""),
        },
        exclusive: offer?.exclusive ?? a.exclusive,
        durationTurns: offerDuration !== undefined ? String(offerDuration) : "",
      },
    }));
  }

  async function handleCounter(e: React.FormEvent, agreementId: string, amend = false) {
    e.preventDefault();
    const draft = counterDrafts[agreementId];
    const cap = Number(draft?.volumeCap);
    const term = draft?.durationTurns.trim() ? Number(draft.durationTurns) : undefined;
    if (!(cap > 0)) {
      showToast(t("validation.positiveVolume"), "error");
      return;
    }
    const priceError = priceValueError(
      draft?.price,
      contractMarketPrices[a_commodity(agreementId)]
    );
    if (priceError) {
      showToast(priceError, "error");
      return;
    }
    if (
      term !== undefined &&
      (!Number.isInteger(term) || term < MIN_DURATION_TURNS || term > MAX_DURATION_TURNS)
    ) {
      showToast(
        t("validation.termRange", { min: MIN_DURATION_TURNS, max: MAX_DURATION_TURNS }),
        "error"
      );
      return;
    }
    setBusyId(agreementId);
    try {
      const res = await fetch(`/api/corporations/${corpId}/supply-agreements/${agreementId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: amend ? "amend" : "counter",
          volumeCap: cap,
          ...priceRequestFields(draft!.price),
          exclusive: draft?.exclusive === true,
          ...(term !== undefined ? { durationTurns: term } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showToast(
          t(amend ? "negotiation.offerAmended" : "negotiation.counterOfferSent"),
          "success"
        );
        setCounterOpenId(null);
        await load();
      } else {
        showToast(apiErrorText(data, t("negotiation.counterOfferFailed")), "error");
      }
    } catch {
      showToast("Network error", "error");
    } finally {
      setBusyId(null);
    }
  }

  async function handlePropose(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBuyer) {
      showToast(t("negotiation.selectCounterparty"), "error");
      return;
    }
    const cap = Number(volumeCap);
    if (!(cap > 0)) {
      showToast(t("validation.positiveVolume"), "error");
      return;
    }
    if (supplyAgreementRequiresState(commodity) && !stateId) {
      showToast(t("validation.localServiceState"), "error");
      return;
    }
    const proposalPriceError = priceValueError(priceValue, contractMarketPrices[commodity]);
    if (proposalPriceError) {
      showToast(proposalPriceError, "error");
      return;
    }
    setSubmitting(true);
    const term = durationTurns.trim() ? Number(durationTurns) : undefined;
    if (
      term !== undefined &&
      (!Number.isInteger(term) || term < MIN_DURATION_TURNS || term > MAX_DURATION_TURNS)
    ) {
      showToast(
        t("validation.termRange", { min: MIN_DURATION_TURNS, max: MAX_DURATION_TURNS }),
        "error"
      );
      setSubmitting(false);
      return;
    }
    try {
      const res = await fetch(`/api/corporations/${corpId}/supply-agreements`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(proposalRole === "supplier"
            ? { buyerCorpId: selectedBuyer.id }
            : { supplierCorpId: selectedBuyer.id }),
          commodity,
          ...(supplyAgreementRequiresState(commodity) ? { stateId } : {}),
          volumeCap: cap,
          ...priceRequestFields(priceValue),
          exclusive,
          ...(term !== undefined ? { durationTurns: term } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        showToast(t("negotiation.openingOfferSent"), "success");
        // Reset form
        setBuyerQuery("");
        setSelectedBuyer(null);
        setVolumeCap("");
        setPriceValue(defaultPriceValue(contractMarketPrices[commodity]));
        setExclusive(false);
        setDurationTurns("");
        setStateId("");
        setShowForm(false);
        await load();
      } else {
        showToast(apiErrorText(data, t("negotiation.failedToPropose")), "error");
      }
    } catch {
      showToast("Network error", "error");
    } finally {
      setSubmitting(false);
    }
  }

  // Cancelled agreements are kept in the record but hidden from the default view
  // so a rejected/expired deal doesn't permanently clutter the panel. A toggle
  // reveals them when the CEO wants the history.
  const cancelledCount = agreements.filter((a) => a.status === "cancelled").length;
  const visible = showCancelled ? agreements : agreements.filter((a) => a.status !== "cancelled");
  const asSupplier = visible.filter((a) => a.supplierCorpId === corpId);
  const asBuyer = visible.filter((a) => a.buyerCorpId === corpId);
  const requiresState = supplyAgreementRequiresState(commodity);
  const stateOptions = requiresState
    ? sortByRegionLabel(
        Object.entries(capacityByState[commodity] ?? {}),
        ([, snapshot]) => snapshot.stateName
      )
    : [];
  // The buyer can only name a state where its own plants use the service.
  const buyerStateOptions =
    requiresState && buyerStatesByCommodity
      ? sortByRegionLabel(buyerStatesByCommodity[commodity] ?? [], (state) => state.name)
      : undefined;
  const selectedCapacity = requiresState
    ? proposalRole === "supplier"
      ? stateId
        ? capacityByState[commodity]?.[stateId]
        : undefined
      : undefined
    : proposalRole === "supplier"
      ? capacityByCommodity[commodity]
      : undefined;

  const formatUnits = (value: number) => Math.round(value).toLocaleString(locale);
  // Damages are anchor values: show them in the viewer's display currency.
  const formatAnchor = (value: number) => formatAmount(value);
  const formatCash = (value: number, currency?: string) => {
    if (!currency) return Math.round(value).toLocaleString(locale);
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        maximumFractionDigits: 0,
        signDisplay: "always",
      }).format(value);
    } catch {
      return `${currency} ${Math.round(value).toLocaleString(locale)}`;
    }
  };

  // Why the last settlement fell short of the cap, in the reader's terms.
  function renderDeliveryStatus(a: SupplyAgreement, role: "supplier" | "buyer") {
    const status = agreementDeliveryStatus(a);
    if (!status) return null;
    const values = {
      commodity: COMMODITY_LABELS[a.commodity],
      state: a.stateId ?? "",
      unit: COMMODITY_UNITS[a.commodity],
      cap: formatUnits(a.volumeCap),
      achievable: status.code === "supplierProducedLess" ? formatUnits(status.achievable) : "",
      used: status.code === "buyerUsedLess" ? formatUnits(status.used) : "",
      delivered: status.code === "marketDeliveredLess" ? formatUnits(status.delivered) : "",
    };
    const key =
      status.code === "buyerCannotReceive"
        ? status.stateScoped && a.stateId
          ? "cannotReceiveLocal"
          : "cannotReceive"
        : status.code;
    const blocking = status.code === "buyerCannotReceive" || status.code === "supplierProducedNone";
    return (
      <p className={`text-body-sm ${blocking ? "text-danger" : "text-warning"}`} role="status">
        {t(`delivery.${role}.${key}`, values)}
      </p>
    );
  }

  function priceSummary(
    terms: {
      priceMode?: "fixed" | "indexed";
      fixedUnitPrice?: number;
      pricePremium: number;
    },
    agreementCommodity: CommodityType
  ): string {
    if (terms.priceMode === "fixed") {
      return t("priceModes.fixedSummary", {
        price: formatAnchor(terms.fixedUnitPrice ?? 0),
        unit: COMMODITY_UNITS[agreementCommodity],
      });
    }
    if (terms.priceMode === "indexed") {
      return t("priceModes.indexedSummary", { percent: fmtPremium(terms.pricePremium) });
    }
    return fmtPremium(terms.pricePremium);
  }

  function renderAgreement(a: SupplyAgreement, role: "supplier" | "buyer") {
    const currentOffer: SupplyAgreementOffer = a.currentOffer ??
      a.offers?.[a.offers.length - 1] ?? {
        revision: 1,
        proposedByCorpId: a.proposedByCorpId,
        volumeCap: a.volumeCap,
        pricePremium: a.pricePremium,
        priceMode: a.priceMode,
        fixedUnitPrice: a.fixedUnitPrice,
        exclusive: a.exclusive,
        ...(a.durationTurns !== undefined ? { durationTurns: a.durationTurns } : {}),
      };
    const displayedTerms = a.status === "pending" ? currentOffer : a;
    const displayedDuration = displayedTerms.durationTurns ?? a.durationTurns;
    const offerHistory = a.offers ?? [currentOffer];
    const canRespond = a.status === "pending" && currentOffer.proposedByCorpId !== corpId;
    const canAccept = canRespond;
    const canCounter = canRespond;
    const canAmend = a.status === "pending" && currentOffer.proposedByCorpId === corpId;
    const canCancel = a.status === "pending" || a.status === "active";
    const counterparty =
      role === "supplier"
        ? { id: a.buyerCorpId, name: a.buyerCorpName, ticker: a.buyerCorpTicker }
        : { id: a.supplierCorpId, name: a.supplierCorpName, ticker: a.supplierCorpTicker };
    return (
      <div key={a._id} className="space-y-2 border-b border-card-border/60 py-3 last:border-b-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-body font-semibold text-foreground">
              {COMMODITY_LABELS[a.commodity]}
              {a.stateId ? (
                <span className="text-muted"> · {displayCanadianRegionCode(a.stateId)}</span>
              ) : null}
            </p>
            <p className="text-body-sm text-muted">
              {role === "supplier" ? "Supplying to " : "Buying from "}
              <Link
                href={`/corporation/${counterparty.id}`}
                className="font-semibold text-foreground hover:text-primary"
              >
                {counterparty.name ?? (role === "supplier" ? "buyer" : "supplier")}
                {counterparty.ticker ? ` (${counterparty.ticker})` : ""}
              </Link>
            </p>
          </div>
          <span className={`shrink-0 text-body-sm font-medium ${STATUS_STYLES[a.status]}`}>
            {a.status}
          </span>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-muted">
          <span>
            Volume cap:{" "}
            <span className="font-medium text-foreground tabular-nums">
              {formatUnits(displayedTerms.volumeCap)}/day
            </span>
          </span>
          <span>
            Price:{" "}
            <span className="font-medium text-foreground">
              {priceSummary(displayedTerms, a.commodity)}
            </span>
          </span>
          {!displayedTerms.priceMode && (
            <span className="basis-full">{t("priceModes.legacyNote")}</span>
          )}
          <span>
            {t("negotiation.term")}:{" "}
            <span className="font-medium text-foreground">
              {displayedDuration
                ? t("negotiation.turns", { count: displayedDuration })
                : t("negotiation.openEnded")}
            </span>
          </span>
        </div>

        {a.status === "pending" && (
          <div className="text-body-sm text-muted">
            <p className="font-semibold text-foreground">
              {t("negotiation.revision", {
                revision: currentOffer.revision,
                author:
                  currentOffer.proposedByCorpId === corpId
                    ? t("negotiation.you")
                    : t("negotiation.counterparty"),
              })}
            </p>
            <p className="mt-1">
              {canRespond ? t("negotiation.acceptOrCounter") : t("negotiation.waiting")}
            </p>
            {offerHistory.length > 1 && (
              <details className="mt-2">
                <summary className="cursor-pointer font-medium text-foreground">
                  {t("negotiation.history", { count: offerHistory.length })}
                </summary>
                <ol className="mt-2 space-y-1">
                  {offerHistory.map((offer) => (
                    <li key={offer.revision}>
                      {t("negotiation.historyLine", {
                        revision: offer.revision,
                        author:
                          offer.proposedByCorpId === corpId
                            ? t("negotiation.you")
                            : t("negotiation.counterparty"),
                        volume: formatUnits(offer.volumeCap),
                        premium: priceSummary(offer, a.commodity),
                      })}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </div>
        )}

        {(a.status === "active" || a.status === "cancelling") && (
          <p className="text-body-sm text-muted">
            {Number.isFinite(a.lastDeliveryTurn) ? (
              <>
                Last delivery:{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {formatUnits(Math.max(0, a.lastDeliveredUnits ?? 0))}{" "}
                  {COMMODITY_UNITS[a.commodity]} on turn {a.lastDeliveryTurn}
                </span>
              </>
            ) : (
              "Awaiting first settlement"
            )}
          </p>
        )}

        {(a.status === "active" || a.status === "cancelling") && renderDeliveryStatus(a, role)}

        {a.status === "cancelling" && a.cancelEffectiveTurn != null && (
          <p className="text-body-sm text-warning">
            {t("negotiation.noticeServed", { turn: a.cancelEffectiveTurn })}
          </p>
        )}
        {a.status === "active" && (
          <p className="text-body-sm text-muted">
            {a.expiresAtTurn != null && (
              <>{t("negotiation.termEnds", { turn: a.expiresAtTurn })} </>
            )}
            {a.cancelNoticeTurns != null &&
              t("negotiation.cancelNotice", { turns: a.cancelNoticeTurns })}
          </p>
        )}

        {(a.status === "active" || a.status === "cancelling") &&
          Number.isFinite(a.lastDeliveryTurn) &&
          (role === "buyer" ||
            a.lastAchievableUnits !== undefined ||
            (a.lastShortfallUnits ?? 0) > 0 ||
            a.lastSupplierCashDelta !== undefined ||
            a.lastBuyerCashDelta !== undefined) && (
            <div
              className={`rounded-lg border p-2.5 text-body-sm ${
                (a.lastShortfallUnits ?? 0) > 0
                  ? "border-danger/40 bg-danger/10"
                  : "border-success/40 bg-success/10"
              }`}
            >
              <p
                className={`font-semibold ${
                  (a.lastShortfallUnits ?? 0) > 0 ? "text-danger" : "text-success"
                }`}
              >
                {(a.lastShortfallUnits ?? 0) > 0
                  ? t("settlement.shortfallDamages")
                  : t("settlement.noDamages")}
              </p>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-muted">
                <dt>{t("settlement.commitment")}</dt>
                <dd className="text-right font-medium text-foreground tabular-nums">
                  {formatUnits(a.volumeCap)} {COMMODITY_UNITS[a.commodity]}
                </dd>
                <dt>{t("settlement.damageCeiling")}</dt>
                <dd className="text-right font-medium text-foreground tabular-nums">
                  {a.lastAchievableUnits === undefined
                    ? t("settlement.unknown")
                    : `${formatUnits(a.lastAchievableUnits)} ${COMMODITY_UNITS[a.commodity]}`}
                </dd>
                <dt>{t("settlement.productionCredited")}</dt>
                <dd className="text-right font-medium text-foreground tabular-nums">
                  {a.lastCreditedProductionUnits === undefined
                    ? t("settlement.unknown")
                    : `${formatUnits(a.lastCreditedProductionUnits)} ${COMMODITY_UNITS[a.commodity]}`}
                </dd>
                <dt>{t("settlement.chargeableShortfall")}</dt>
                <dd className="text-right font-medium text-foreground tabular-nums">
                  {formatUnits(a.lastShortfallUnits ?? 0)} {COMMODITY_UNITS[a.commodity]}
                </dd>
                <dt>{t("settlement.damagesAssessed")}</dt>
                <dd className="text-right font-medium text-foreground tabular-nums">
                  {formatAnchor(a.lastShortfallPenaltyAnchor ?? 0)}
                </dd>
                <dt>{t("settlement.netCash")}</dt>
                <dd className="text-right font-medium text-foreground tabular-nums">
                  {formatCash(
                    role === "buyer" ? (a.lastBuyerCashDelta ?? 0) : (a.lastSupplierCashDelta ?? 0),
                    role === "buyer" ? a.lastBuyerCashCurrency : a.lastSupplierCashCurrency
                  )}
                </dd>
                {(a.lastUnpaidSettlementAnchor ?? 0) > 0 && (
                  <>
                    <dt>{t("settlement.unpaid")}</dt>
                    <dd className="text-right font-medium text-warning tabular-nums">
                      {formatAnchor(a.lastUnpaidSettlementAnchor ?? 0)}
                    </dd>
                  </>
                )}
              </dl>
              <p className="mt-2 text-muted">{t("settlement.explanation")}</p>
            </div>
          )}

        {(canAccept || canCounter || canAmend || canCancel) && (
          <div className="flex flex-wrap gap-2 border-t border-card-border pt-3">
            {canAccept && (
              <button
                type="button"
                disabled={busyId === a._id}
                onClick={() =>
                  handleAction(a._id, { action: "accept", reviewedRevision: currentOffer.revision })
                }
                className="inline-flex h-7 items-center rounded-md border border-success bg-success px-2.5 text-body-sm font-medium text-white transition-colors hover:bg-success/90 disabled:opacity-50"
              >
                {busyId === a._id ? t("negotiation.working") : t("negotiation.accept")}
              </button>
            )}
            {canCounter && (
              <button
                type="button"
                disabled={busyId === a._id}
                onClick={() => openCounter(a)}
                className="inline-flex h-7 items-center rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated disabled:opacity-50"
              >
                {t("negotiation.counter")}
              </button>
            )}
            {canAmend && (
              <button
                type="button"
                disabled={busyId === a._id}
                onClick={() => openCounter(a)}
                className="inline-flex h-7 items-center rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated disabled:opacity-50"
              >
                {t("negotiation.amend")}
              </button>
            )}
            {canCancel && (
              <button
                type="button"
                disabled={busyId === a._id}
                onClick={() => handleAction(a._id, { action: "cancel" })}
                className="inline-flex h-7 items-center rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated disabled:opacity-50"
              >
                {busyId === a._id ? t("negotiation.working") : t("negotiation.cancel")}
              </button>
            )}
          </div>
        )}

        {counterOpenId === a._id && (canCounter || canAmend) && (
          <form
            onSubmit={(event) => void handleCounter(event, a._id, canAmend)}
            className="space-y-3 border-t border-card-border pt-3"
          >
            <p className="text-body-sm font-semibold text-foreground">
              {t(canAmend ? "negotiation.yourAmendment" : "negotiation.yourCounter")}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-body-sm text-muted">
                <span className="font-semibold text-foreground">
                  {t("negotiation.volumePerTurn")}
                </span>
                <input
                  type="number"
                  min={1}
                  value={counterDrafts[a._id]?.volumeCap ?? ""}
                  onChange={(event) =>
                    setCounterDrafts((current) => ({
                      ...current,
                      [a._id]: { ...current[a._id]!, volumeCap: event.target.value },
                    }))
                  }
                  className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
                />
              </label>
              <div className="sm:col-span-2">
                <ContractPriceFields
                  value={counterDrafts[a._id]!.price}
                  onChange={(price) =>
                    setCounterDrafts((current) => ({
                      ...current,
                      [a._id]: { ...current[a._id]!, price },
                    }))
                  }
                  marketPrice={contractMarketPrices[a.commodity]}
                  billedPrice={contractReferencePrices[a.commodity]}
                  unit={COMMODITY_UNITS[a.commodity]}
                  formatPrice={formatAnchor}
                />
              </div>
              <label className="space-y-1 text-body-sm text-muted">
                <span className="font-semibold text-foreground">{t("negotiation.term")}</span>
                <input
                  type="number"
                  min={MIN_DURATION_TURNS}
                  max={MAX_DURATION_TURNS}
                  placeholder={t("negotiation.openEnded")}
                  value={counterDrafts[a._id]?.durationTurns ?? ""}
                  onChange={(event) =>
                    setCounterDrafts((current) => ({
                      ...current,
                      [a._id]: { ...current[a._id]!, durationTurns: event.target.value },
                    }))
                  }
                  className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-2 self-end pb-2 text-body-sm text-muted">
                <input
                  type="checkbox"
                  checked={counterDrafts[a._id]?.exclusive ?? false}
                  onChange={(event) =>
                    setCounterDrafts((current) => ({
                      ...current,
                      [a._id]: { ...current[a._id]!, exclusive: event.target.checked },
                    }))
                  }
                  className="accent-primary"
                />
                {t("negotiation.exclusiveSupply")}
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCounterOpenId(null)}
                className="inline-flex h-7 items-center rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
              >
                {t("negotiation.close")}
              </button>
              <button
                type="submit"
                disabled={busyId === a._id}
                className="inline-flex h-7 items-center rounded-md border border-primary bg-primary px-2.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
              >
                {busyId === a._id
                  ? t("negotiation.sending")
                  : t(canAmend ? "negotiation.sendAmendment" : "negotiation.sendCounter")}
              </button>
            </div>
          </form>
        )}
      </div>
    );
  }

  return (
    <div id="supply-agreements" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-card-border pb-1.5">
        <div>
          <h2 className="text-body font-semibold text-foreground">Supply agreements</h2>
          <p className="mt-1 text-body-sm text-muted max-w-lg">{t("negotiation.intro")}</p>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          aria-expanded={showForm}
          aria-controls={`supply-proposal-${corpId}`}
          className="inline-flex h-7 items-center rounded-md border border-primary bg-primary px-2.5 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          {showForm ? t("negotiation.close") : t("negotiation.proposeButton")}
        </button>
      </div>

      {showForm && (
        <form
          id={`supply-proposal-${corpId}`}
          onSubmit={handlePropose}
          className="space-y-4 border-t border-card-border pt-3"
        >
          <div className="space-y-2">
            <p className="text-body-sm font-semibold text-foreground">
              {t("negotiation.openingQuestion")}
            </p>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["supplier", t("negotiation.supplierRole")],
                  ["buyer", t("negotiation.buyerRole")],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setProposalRole(value);
                    setSelectedBuyer(null);
                    setBuyerQuery("");
                    setStateId("");
                  }}
                  className={`inline-flex h-7 items-center px-2.5 text-body-sm ${pillClass(
                    proposalRole === value
                  )}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-body-sm text-muted">{t("negotiation.openingHelp")}</p>
          </div>

          {/* Counterparty picker */}
          <div className="space-y-1">
            <label className="text-body-sm font-semibold text-foreground">
              {proposalRole === "supplier"
                ? t("negotiation.buyerCorporation")
                : t("negotiation.supplierCorporation")}
            </label>
            {selectedBuyer ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-elevated px-3 py-2">
                <span className="text-body text-foreground truncate">
                  {selectedBuyer.name}
                  {selectedBuyer.countryId ? ` · ${selectedBuyer.countryId}` : ""}
                  {selectedBuyer.ticker ? ` (${selectedBuyer.ticker})` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBuyer(null);
                    setBuyerQuery("");
                  }}
                  className="text-body-sm text-muted hover:text-foreground"
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  value={buyerQuery}
                  onChange={(e) => setBuyerQuery(e.target.value)}
                  placeholder={t("negotiation.searchPlaceholder")}
                  className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
                />
                {buyerResults.length > 0 && (
                  <ul className="mt-1 max-h-48 overflow-y-auto rounded-lg border border-card-border bg-card">
                    {buyerResults.map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBuyer(r);
                            setBuyerResults([]);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-body text-foreground hover:bg-card-elevated"
                        >
                          <span className="truncate">{r.name}</span>
                          <span className="shrink-0 text-body-sm text-muted">
                            {[r.countryId, r.ticker].filter(Boolean).join(" · ")}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-body-sm text-muted">{t("negotiation.counterpartyHelp")}</p>
              </>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {/* Commodity */}
            <div className="space-y-1">
              <label className="text-body-sm font-semibold text-foreground">Commodity</label>
              <select
                value={commodity}
                onChange={(e) => {
                  setCommodity(e.target.value as CommodityType);
                  setStateId("");
                }}
                className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
              >
                {AGREEMENT_COMMODITIES.map((c) => (
                  <option key={c} value={c}>
                    {COMMODITY_LABELS[c]}
                  </option>
                ))}
              </select>
              {requiresState && (
                <>
                  <label className="block pt-1 text-body-sm font-semibold text-foreground">
                    Fulfilled from state
                  </label>
                  {proposalRole === "supplier" ? (
                    <select
                      value={stateId}
                      onChange={(e) => setStateId(e.target.value)}
                      disabled={stateOptions.length === 0}
                      className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none disabled:opacity-60"
                    >
                      <option value="">
                        {stateOptions.length === 0
                          ? t("negotiation.noLocalServicePlants")
                          : t("negotiation.selectState")}
                      </option>
                      {stateOptions.map(([id, snapshot]) => (
                        <option key={id} value={id}>
                          {snapshot.stateName} ({id})
                        </option>
                      ))}
                    </select>
                  ) : buyerStateOptions ? (
                    <select
                      value={stateId}
                      onChange={(e) => setStateId(e.target.value)}
                      disabled={buyerStateOptions.length === 0}
                      className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none disabled:opacity-60"
                    >
                      <option value="">
                        {buyerStateOptions.length === 0
                          ? t("negotiation.noBuyerPlantsForService")
                          : t("negotiation.selectState")}
                      </option>
                      {buyerStateOptions.map((state) => (
                        <option key={state.id} value={state.id}>
                          {state.name} ({state.id})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={stateId}
                      onChange={(e) => setStateId(e.target.value.toUpperCase())}
                      placeholder={t("negotiation.statePlaceholder")}
                      maxLength={32}
                      className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
                    />
                  )}
                  <p className="text-body-sm text-muted">{t("negotiation.localServiceHelp")}</p>
                  {proposalRole === "buyer" && (
                    <p className="text-body-sm text-muted">{t("negotiation.buyerFreightHelp")}</p>
                  )}
                </>
              )}
            </div>

            {/* Volume cap */}
            <div className="space-y-1">
              <label className="text-body-sm font-semibold text-foreground">
                {t("negotiation.volumeLabel")}
              </label>
              <input
                type="number"
                min={1}
                value={volumeCap}
                onChange={(e) => setVolumeCap(e.target.value)}
                placeholder={t("negotiation.volumePlaceholder")}
                className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
              />
              <p className="text-body-sm text-muted">{t("negotiation.volumeHelp")}</p>
              {selectedCapacity && (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-lg border border-card-border bg-card-elevated p-2 text-body-sm text-muted">
                  <dt>{t("capacity.current")}</dt>
                  <dd className="text-right font-medium text-foreground tabular-nums">
                    {formatUnits(selectedCapacity.currentCapacityUnits)}{" "}
                    {COMMODITY_UNITS[commodity]}
                  </dd>
                  <dt>{t("capacity.latestAchievable")}</dt>
                  <dd className="text-right font-medium text-foreground tabular-nums">
                    {selectedCapacity.achievableUnits === null
                      ? t("settlement.unknown")
                      : `${formatUnits(selectedCapacity.achievableUnits)} ${COMMODITY_UNITS[commodity]}`}
                  </dd>
                  <dt>{t("capacity.maximumContract")}</dt>
                  <dd className="text-right font-medium text-foreground tabular-nums">
                    {formatUnits(selectedCapacity.maxContractUnits)} {COMMODITY_UNITS[commodity]}
                  </dd>
                </dl>
              )}
              <p className="text-body-sm text-warning">
                {t("capacity.penaltyWarning", { penaltyPercent: SHORTFALL_PENALTY_PCT })}
              </p>
            </div>
          </div>

          {/* Price option */}
          <div className="space-y-2">
            <ContractPriceFields
              value={priceValue}
              onChange={setPriceValue}
              marketPrice={contractMarketPrices[commodity]}
              billedPrice={contractReferencePrices[commodity]}
              unit={COMMODITY_UNITS[commodity]}
              formatPrice={formatAnchor}
            />
            {(() => {
              const reference = contractReferencePrices[commodity];
              const cap = Number(volumeCap);
              if (!(typeof reference === "number" && reference > 0 && cap > 0)) return null;
              const unit = COMMODITY_UNITS[commodity];
              const market = contractMarketPrices[commodity] ?? reference;
              const fixed = Number(priceValue.fixedPrice);
              const perUnit =
                priceValue.priceMode === "fixed"
                  ? Number.isFinite(fixed)
                    ? fixed
                    : market
                  : market * (1 + priceValue.percent / 100);
              const perDay = cap * perUnit;
              return (
                <ul className="space-y-0.5 rounded-lg border border-card-border bg-card-elevated p-2 text-body-sm text-muted">
                  <li>
                    {t("negotiation.moneyPerDay", {
                      units: formatUnits(cap),
                      unit,
                      value: formatAnchor(perDay),
                    })}
                  </li>
                  {durationTurns !== "" && Number(durationTurns) > 0 && (
                    <li>
                      {t("negotiation.moneyOverTerm", {
                        turns: Number(durationTurns),
                        value: formatAnchor((perDay / 24) * Number(durationTurns)),
                      })}
                    </li>
                  )}
                </ul>
              );
            })()}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="space-y-1 text-body-sm text-muted">
              <span className="font-semibold text-foreground">{t("negotiation.term")}</span>
              <input
                type="number"
                min={MIN_DURATION_TURNS}
                max={MAX_DURATION_TURNS}
                value={durationTurns}
                onChange={(e) => setDurationTurns(e.target.value)}
                placeholder={t("negotiation.openEnded")}
                className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
              />
              <span className="block text-body-sm">
                {t("negotiation.termHelp", { min: MIN_DURATION_TURNS, max: MAX_DURATION_TURNS })}
              </span>
            </label>
            <label className="flex items-center gap-2 self-start pt-6 text-body-sm text-muted">
              <input
                type="checkbox"
                checked={exclusive}
                onChange={(e) => setExclusive(e.target.checked)}
                className="accent-primary"
              />
              {t("negotiation.exclusiveBuyer")}
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
            >
              {submitting ? t("negotiation.sending") : t("negotiation.sendOpening")}
            </button>
          </div>
        </form>
      )}

      <p className="text-body-sm text-muted">
        Send direct supply contract requests from the CEO Office desk or use Propose agreement
        above.
      </p>

      {loading ? (
        <p className="text-body-sm text-muted">Loading agreements…</p>
      ) : agreements.length === 0 ? (
        <p className="py-2 text-body-sm text-muted">
          No supply agreements yet. Propose one to lock in an off-market commodity deal.
        </p>
      ) : (
        <div className="space-y-6">
          {asSupplier.length > 0 && (
            <div className="space-y-3">
              <h3 className="border-b border-card-border pb-1 text-body-lg font-medium text-muted">
                As supplier
              </h3>
              <div className="grid gap-x-8 sm:grid-cols-2">
                {asSupplier.map((a) => renderAgreement(a, "supplier"))}
              </div>
            </div>
          )}
          {asBuyer.length > 0 && (
            <div className="space-y-3">
              <h3 className="border-b border-card-border pb-1 text-body-lg font-medium text-muted">
                As buyer
              </h3>
              <div className="grid gap-x-8 sm:grid-cols-2">
                {asBuyer.map((a) => renderAgreement(a, "buyer"))}
              </div>
            </div>
          )}
          {asSupplier.length === 0 && asBuyer.length === 0 && (
            <p className="py-2 text-body-sm text-muted">
              No active agreements. {cancelledCount > 0 && "Cancelled deals are hidden."}
            </p>
          )}
          {cancelledCount > 0 && (
            <button
              type="button"
              onClick={() => setShowCancelled((v) => !v)}
              className="text-body-sm font-medium text-muted transition-colors hover:text-foreground"
            >
              {showCancelled ? "Hide cancelled" : `Show cancelled (${cancelledCount})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
