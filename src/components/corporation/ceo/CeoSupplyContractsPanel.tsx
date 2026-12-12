"use client";

import { useCallback, useEffect, useState } from "react";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { isRetailRoutedCommodity } from "@/lib/stores/rules/stock/sectorConfig";
import type { SectorDetail } from "../CorporationPageTypes";

const CONSUMER_PRODUCER_TYPES: ReadonlySet<string> = new Set([
  "agriculture",
  "manufacturing",
  "technology",
]);

const CONTRACT_COMMODITIES: readonly CommodityType[] = [
  "food",
  "consumer_goods",
  "electronics",
  "steel",
  "energy",
  "chemicals",
  "building_materials",
  "freight",
];

const PRICE_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: "-10%", value: -0.1 },
  { label: "-5% (Glut)", value: -0.05 },
  { label: "Market (0%)", value: 0 },
  { label: "+3% (Priority)", value: 0.03 },
  { label: "+8%", value: 0.08 },
];

interface CounterpartyOption {
  corpId: string;
  name: string;
  ticker: string | null;
  isNpp: boolean;
  countryId: string;
  sectorCount: number;
  estimatedUnitsPerDay: number;
  sellThrough: number | null;
  sellToRetailPool: boolean;
  glutDiscountLikelyAccepted: boolean | null;
}

interface AgreementSummary {
  _id: string;
  supplierCorpId: string;
  supplierCorpName?: string;
  buyerCorpId: string;
  buyerCorpName?: string;
  commodity: CommodityType;
  volumeCap: number;
  volumeMode?: "fixed_units" | "output_share";
  outputShare?: number;
  pricePremium: number;
  priceMode?: "fixed" | "indexed";
  fixedUnitPrice?: number;
  status: "pending" | "active" | "cancelling" | "cancelled";
  proposedByCorpId: string;
  currentOffer?: {
    revision: number;
    proposedByCorpId: string;
    volumeCap: number;
    volumeMode?: "fixed_units" | "output_share";
    outputShare?: number;
    pricePremium: number;
    priceMode?: "fixed" | "indexed";
    fixedUnitPrice?: number;
  };
}

interface ComposerState {
  role: "buyer" | "seller";
  commodity: CommodityType;
  counterpartyCorpId: string;
  volumeChoice: "share_100" | "share_50" | "fixed";
  fixedUnits: string;
  pricePremium: number;
}

function formatPriceTerms(
  priceMode: "fixed" | "indexed" | undefined,
  pricePremium: number,
  fixedUnitPrice?: number
): string {
  if (priceMode === "fixed" && fixedUnitPrice != null) {
    return `Fixed ${Math.round(fixedUnitPrice)}/u`;
  }
  if (Math.abs(pricePremium) < 1e-6) return "Market (0%)";
  const pct = Math.round(pricePremium * 100);
  return `Market ${pct > 0 ? `+${pct}` : pct}%`;
}

function formatVolumeTerms(
  volumeCap: number,
  volumeMode?: "fixed_units" | "output_share",
  outputShare?: number
): string {
  if (volumeMode === "output_share" && outputShare != null) {
    return `${Math.round(outputShare * 100)}% of output (up to ${Math.round(volumeCap)}/day)`;
  }
  return `${Math.round(volumeCap)}/day`;
}

/**
 * CEO Office direct supply contracts desk and consumer-producer wholesale pool
 * controls. Replaces the old global Supply Offer Board with direct CEO-to-CEO
 * contract proposals.
 */
export default function CeoSupplyContractsPanel({
  corpId,
  sectors,
  supplyAgreementsEnabled,
  retailV2Enabled = false,
  onRefresh,
}: {
  corpId: string;
  sectors: SectorDetail[];
  supplyAgreementsEnabled: boolean;
  retailV2Enabled?: boolean;
  onRefresh: () => void;
}) {
  const consumerProducerSectors = sectors.filter(
    (s) => !s.mothballed && CONSUMER_PRODUCER_TYPES.has(s.sectorType)
  );
  const ownsRetail = sectors.some((s) => !s.mothballed && s.sectorType === "retail");

  const [poolState, setPoolState] = useState<Record<string, boolean>>({});
  const [poolBusyId, setPoolBusyId] = useState<string | null>(null);
  const [composer, setComposer] = useState<ComposerState>(() => ({
    role: ownsRetail || consumerProducerSectors.length === 0 ? "buyer" : "seller",
    commodity: "consumer_goods",
    counterpartyCorpId: "",
    volumeChoice: "share_100",
    fixedUnits: "500",
    pricePremium: -0.05,
  }));
  const [counterparties, setCounterparties] = useState<CounterpartyOption[]>([]);
  const [agreements, setAgreements] = useState<AgreementSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const loadAgreements = useCallback(
    async (signal?: AbortSignal) => {
      if (!supplyAgreementsEnabled) return;
      try {
        const res = await fetch(`/api/corporations/${corpId}/supply-agreements`, {
          signal,
          cache: "no-store",
        });
        if (!res.ok || signal?.aborted) return;
        const json = (await res.json()) as { agreements?: AgreementSummary[] };
        if (!signal?.aborted) {
          setAgreements((json.agreements ?? []).filter((a) => a.status !== "cancelled"));
        }
      } catch (err: unknown) {
        if (!signal?.aborted && err instanceof Error) {
          setStatus({ tone: "err", text: "Could not load direct supply contracts." });
        }
      }
    },
    [corpId, supplyAgreementsEnabled]
  );

  useEffect(() => {
    if (!supplyAgreementsEnabled) return;
    const controller = new AbortController();
    fetch(`/api/corporations/${corpId}/supply-agreements`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok || controller.signal.aborted) return;
        const json = (await res.json()) as { agreements?: AgreementSummary[] };
        if (!controller.signal.aborted) {
          setAgreements((json.agreements ?? []).filter((a) => a.status !== "cancelled"));
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted && err instanceof Error) {
          setStatus({ tone: "err", text: "Could not load direct supply contracts." });
        }
      });
    return () => controller.abort();
  }, [corpId, supplyAgreementsEnabled]);

  useEffect(() => {
    if (!supplyAgreementsEnabled) return;
    const controller = new AbortController();
    const qs = new URLSearchParams({
      view: "counterparties",
      role: composer.role,
      commodity: composer.commodity,
    });
    fetch(`/api/corporations/${corpId}/supply-agreements?${qs.toString()}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as { counterparties?: CounterpartyOption[] };
        if (controller.signal.aborted) return;
        const list = json.counterparties ?? [];
        setCounterparties(list);
        setComposer((prev) => ({
          ...prev,
          counterpartyCorpId: list.some((c) => c.corpId === prev.counterpartyCorpId)
            ? prev.counterpartyCorpId
            : (list[0]?.corpId ?? ""),
        }));
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted && err instanceof Error) {
          setStatus({ tone: "err", text: "Could not load counterparty directory." });
        }
      });
    return () => controller.abort();
  }, [corpId, composer.role, composer.commodity, supplyAgreementsEnabled]);

  if (!supplyAgreementsEnabled && !(retailV2Enabled && consumerProducerSectors.length > 0)) {
    return null;
  }

  async function toggleRetailPool(sector: SectorDetail, nextEnabled: boolean) {
    setPoolBusyId(sector._id);
    setStatus(null);
    try {
      const res = await fetch(
        `/api/corporations/${corpId}/sectors/${sector._id}/policy?scope=retail-pool`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sellToRetailPool: nextEnabled }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setStatus({ tone: "err", text: json.error ?? "Could not update retail wholesale pool." });
        return;
      }
      setPoolState((prev) => ({ ...prev, [sector._id]: nextEnabled }));
      setStatus({
        tone: "ok",
        text: `${sector.displayName || sector.stateName}: auto-sell to retail pool ${nextEnabled ? "enabled" : "disabled"}.`,
      });
      onRefresh();
    } catch {
      setStatus({ tone: "err", text: "Network error while updating retail pool." });
    } finally {
      setPoolBusyId(null);
    }
  }

  async function handlePropose(e: React.FormEvent) {
    e.preventDefault();
    if (!composer.counterpartyCorpId) {
      setStatus({ tone: "err", text: "Select a counterparty corporation first." });
      return;
    }
    const target = counterparties.find((c) => c.corpId === composer.counterpartyCorpId);
    const isShare = composer.volumeChoice !== "fixed";
    const outputShare = composer.volumeChoice === "share_100" ? 1 : 0.5;
    const rawCap = isShare
      ? Math.max(100, Math.round((target?.estimatedUnitsPerDay || 500) * outputShare))
      : Math.max(1, Math.round(Number(composer.fixedUnits) || 0));

    if (!Number.isFinite(rawCap) || rawCap <= 0) {
      setStatus({ tone: "err", text: "Enter a positive daily unit volume." });
      return;
    }

    setBusy(true);
    setStatus(null);
    try {
      const payload: Record<string, unknown> = {
        commodity: composer.commodity,
        volumeCap: rawCap,
        volumeMode: isShare ? "output_share" : "fixed_units",
        ...(isShare ? { outputShare } : {}),
        priceMode: "indexed",
        pricePremium: composer.pricePremium,
        exclusive: false,
        ...(composer.role === "buyer"
          ? { supplierCorpId: composer.counterpartyCorpId }
          : { buyerCorpId: composer.counterpartyCorpId }),
      };
      const res = await fetch(`/api/corporations/${corpId}/supply-agreements`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setStatus({ tone: "err", text: json.error ?? "Could not send supply contract request." });
        return;
      }
      setStatus({
        tone: "ok",
        text: `Sent direct supply contract request to ${target?.name ?? "counterparty"}.`,
      });
      await loadAgreements();
      onRefresh();
    } catch {
      setStatus({ tone: "err", text: "Network error while sending contract request." });
    } finally {
      setBusy(false);
    }
  }

  async function respondAgreement(
    agreement: AgreementSummary,
    action: "accept" | "cancel"
  ): Promise<void> {
    setBusy(true);
    setStatus(null);
    try {
      const body =
        action === "accept"
          ? { action: "accept", reviewedRevision: agreement.currentOffer?.revision ?? 1 }
          : { action: "cancel" };
      const res = await fetch(`/api/corporations/${corpId}/supply-agreements/${agreement._id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setStatus({ tone: "err", text: json.error ?? "Could not update agreement." });
        return;
      }
      setStatus({
        tone: "ok",
        text: action === "accept" ? "Supply contract accepted." : "Supply contract updated.",
      });
      await loadAgreements();
      onRefresh();
    } catch {
      setStatus({ tone: "err", text: "Network error while updating agreement." });
    } finally {
      setBusy(false);
    }
  }

  const retailRouted = isRetailRoutedCommodity(composer.commodity);

  return (
    <section
      aria-labelledby="ceo-supply-contracts-heading"
      className="space-y-5 rounded-xl border border-card-border bg-surface p-4"
    >
      <div>
        <h2 id="ceo-supply-contracts-heading" className="text-body-lg font-semibold">
          {retailV2Enabled ? "Retail channel & direct supply contracts" : "Direct supply contracts"}
        </h2>
        <p className="mt-1 text-body-sm text-muted">
          {retailV2Enabled
            ? "Only household consumer goods (Food, Consumer goods, Electronics) route through retail stores, where direct-to-consumer sales reach 60% to 65% without stores. Industrial and service outputs (steel, energy, construction, healthcare, freight) trade direct with zero retail penalty."
            : "Send bilateral supply contract requests directly to another corporation's CEO, using either fixed daily units or a percentage of supplier output."}
        </p>
      </div>

      {status && (
        <p
          role="status"
          className={`text-body-sm ${status.tone === "err" ? "text-error" : "text-success"}`}
        >
          {status.text}
        </p>
      )}

      {retailV2Enabled && consumerProducerSectors.length > 0 && (
        <div className="space-y-2 rounded-lg border border-card-border bg-background p-3">
          <div className="text-body-sm font-semibold">
            Producer wholesale pool (consumer-good sites)
          </div>
          <p className="text-body-sm text-muted">
            When ON, unsold consumer output automatically enters the shared retail wholesale pool so
            stores buy from cheapest to highest. Turn OFF to restrict a site to direct sales and
            signed supply contracts only.
          </p>
          <div className="divide-y divide-card-border">
            {consumerProducerSectors.map((sector) => {
              const enabled = poolState[sector._id] ?? sector.sellToRetailPool ?? true;
              const isBusy = poolBusyId === sector._id;
              return (
                <div
                  key={sector._id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-body-sm"
                >
                  <div>
                    <span className="font-medium">
                      {sector.displayName || `${sector.stateName} ${sector.sectorLabel}`}
                    </span>
                    <span className="ml-2 text-muted">({sector.stateName})</span>
                  </div>
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-pressed={enabled}
                    onClick={() => void toggleRetailPool(sector, !enabled)}
                    className={`rounded-md border px-3 py-1 text-body-sm font-medium transition-colors ${
                      enabled
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-card-border bg-surface text-muted"
                    }`}
                  >
                    {isBusy ? "Saving..." : `Auto-sell to retail pool: ${enabled ? "ON" : "OFF"}`}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {supplyAgreementsEnabled && (
        <div className="space-y-4">
          <form
            onSubmit={handlePropose}
            className="space-y-3 rounded-lg border border-card-border bg-background p-3 text-body-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">Send direct CEO-to-CEO contract request</span>
              <div className="flex gap-1.5">
                {(
                  [
                    { id: "buyer" as const, label: "Request to buy" },
                    { id: "seller" as const, label: "Offer to sell" },
                  ] as const
                ).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setComposer((prev) => ({ ...prev, role: r.id }))}
                    className={`rounded-md border px-2.5 py-1 font-medium ${
                      composer.role === r.id
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-card-border text-muted"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="block font-medium">Commodity</span>
                <select
                  aria-label="Contract commodity"
                  value={composer.commodity}
                  onChange={(e) =>
                    setComposer((prev) => ({
                      ...prev,
                      commodity: e.target.value as CommodityType,
                    }))
                  }
                  className="h-9 w-full rounded-md border border-card-border bg-surface px-2 text-foreground"
                >
                  {CONTRACT_COMMODITIES.map((c) => (
                    <option key={c} value={c}>
                      {COMMODITY_LABELS[c]}
                    </option>
                  ))}
                </select>
                {retailV2Enabled && (
                  <span className="block text-muted">
                    {retailRouted
                      ? "Retail-routed consumer good (eligible for store wholesale & chain contracts)"
                      : "Direct B2B commodity (sells direct with zero retail DTC penalty)"}
                  </span>
                )}
              </label>

              <label className="space-y-1">
                <span className="block font-medium">
                  {composer.role === "buyer" ? "Supplier corporation" : "Retailer / buyer"}
                </span>
                <select
                  aria-label="Counterparty corporation"
                  value={composer.counterpartyCorpId}
                  onChange={(e) =>
                    setComposer((prev) => ({ ...prev, counterpartyCorpId: e.target.value }))
                  }
                  className="h-9 w-full rounded-md border border-card-border bg-surface px-2 text-foreground"
                >
                  {counterparties.length === 0 ? (
                    <option value="">No active counterparties found</option>
                  ) : (
                    counterparties.map((c) => (
                      <option key={c.corpId} value={c.corpId}>
                        {c.name}
                        {c.ticker ? ` (${c.ticker})` : ""}
                        {c.isNpp ? " [NPP]" : ""} ({c.estimatedUnitsPerDay}/day
                        {c.sellThrough != null ? `, ${Math.round(c.sellThrough * 100)}% fill` : ""}
                        {c.glutDiscountLikelyAccepted ? ", glut discount likely" : ""})
                      </option>
                    ))
                  )}
                </select>
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <span className="block font-medium">Volume commitment</span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "share_100" as const, label: "100% of output" },
                      { id: "share_50" as const, label: "50% of output" },
                      { id: "fixed" as const, label: "Exact units/day" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setComposer((prev) => ({ ...prev, volumeChoice: opt.id }))}
                      className={`rounded-md border px-2.5 py-1 ${
                        composer.volumeChoice === opt.id
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {composer.volumeChoice === "fixed" && (
                  <input
                    type="number"
                    min={1}
                    aria-label="Exact units per day"
                    value={composer.fixedUnits}
                    onChange={(e) =>
                      setComposer((prev) => ({ ...prev, fixedUnits: e.target.value }))
                    }
                    className="mt-1 h-8 w-36 rounded-md border border-card-border bg-surface px-2"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <span className="block font-medium">Price relative to market</span>
                <div className="flex flex-wrap gap-1.5">
                  {PRICE_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setComposer((prev) => ({ ...prev, pricePremium: p.value }))}
                      className={`rounded-md border px-2.5 py-1 ${
                        Math.abs(composer.pricePremium - p.value) < 1e-6
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !composer.counterpartyCorpId}
                className="rounded-md bg-primary px-4 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
              >
                {busy ? "Sending..." : "Send contract request"}
              </button>
            </div>
          </form>

          {agreements.length > 0 && (
            <div className="space-y-2">
              <div className="text-body-sm font-semibold">
                Active &amp; pending direct contracts ({agreements.length})
              </div>
              <div className="divide-y divide-card-border rounded-lg border border-card-border bg-background">
                {agreements.map((a) => {
                  const offer = a.currentOffer;
                  const isSupplier = a.supplierCorpId === corpId;
                  const peerName = isSupplier
                    ? (a.buyerCorpName ?? a.buyerCorpId)
                    : (a.supplierCorpName ?? a.supplierCorpId);
                  const lastProposer = offer?.proposedByCorpId ?? a.proposedByCorpId;
                  const canAccept = a.status === "pending" && lastProposer !== corpId;
                  const vol = formatVolumeTerms(
                    offer?.volumeCap ?? a.volumeCap,
                    offer?.volumeMode ?? a.volumeMode,
                    offer?.outputShare ?? a.outputShare
                  );
                  const price = formatPriceTerms(
                    offer?.priceMode ?? a.priceMode,
                    offer?.pricePremium ?? a.pricePremium,
                    offer?.fixedUnitPrice ?? a.fixedUnitPrice
                  );
                  return (
                    <div
                      key={a._id}
                      className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-body-sm"
                    >
                      <div>
                        <span className="font-semibold">
                          {COMMODITY_LABELS[a.commodity] ?? a.commodity}
                        </span>{" "}
                        <span className="text-muted">
                          ({isSupplier ? "selling to" : "buying from"} {peerName})
                        </span>
                        <div className="text-muted">
                          {vol} | {price} | <span className="capitalize">{a.status}</span>
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        {canAccept && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void respondAgreement(a, "accept")}
                            className="rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground"
                          >
                            Accept
                          </button>
                        )}
                        {(a.status === "pending" || a.status === "active") && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void respondAgreement(a, "cancel")}
                            className="rounded-md border border-card-border px-2.5 py-1 text-muted hover:text-foreground"
                          >
                            {a.status === "pending"
                              ? canAccept
                                ? "Decline"
                                : "Withdraw"
                              : "Cancel"}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
