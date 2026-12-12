"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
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

const PRICE_PRESETS: ReadonlyArray<{
  labelKey:
    | "pricePresetMinus10"
    | "pricePresetMinus5"
    | "pricePresetMarket"
    | "pricePresetPlus3"
    | "pricePresetPlus8";
  value: number;
}> = [
  { labelKey: "pricePresetMinus10", value: -0.1 },
  { labelKey: "pricePresetMinus5", value: -0.05 },
  { labelKey: "pricePresetMarket", value: 0 },
  { labelKey: "pricePresetPlus3", value: 0.03 },
  { labelKey: "pricePresetPlus8", value: 0.08 },
];

const STATUS_KEY: Record<
  AgreementSummary["status"],
  "statusPending" | "statusActive" | "statusCancelling" | "statusCancelled"
> = {
  pending: "statusPending",
  active: "statusActive",
  cancelling: "statusCancelling",
  cancelled: "statusCancelled",
};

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
  const t = useTranslations("corporations.ceoSupplyContracts");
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
          setStatus({ tone: "err", text: t("loadAgreementsError") });
        }
      }
    },
    [corpId, supplyAgreementsEnabled, t]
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
          setStatus({ tone: "err", text: t("loadAgreementsError") });
        }
      });
    return () => controller.abort();
  }, [corpId, supplyAgreementsEnabled, t]);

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
          setStatus({ tone: "err", text: t("loadCounterpartiesError") });
        }
      });
    return () => controller.abort();
  }, [corpId, composer.role, composer.commodity, supplyAgreementsEnabled, t]);

  if (!supplyAgreementsEnabled && !(retailV2Enabled && consumerProducerSectors.length > 0)) {
    return null;
  }

  function formatPriceTerms(
    priceMode: "fixed" | "indexed" | undefined,
    pricePremium: number,
    fixedUnitPrice?: number
  ): string {
    if (priceMode === "fixed" && fixedUnitPrice != null) {
      return t("termsFixedPrice", { price: Math.round(fixedUnitPrice) });
    }
    if (Math.abs(pricePremium) < 1e-6) return t("termsMarketZero");
    const pct = Math.round(pricePremium * 100);
    return t("termsMarketOffset", { signedPct: pct > 0 ? `+${pct}` : `${pct}` });
  }

  function formatVolumeTerms(
    volumeCap: number,
    volumeMode?: "fixed_units" | "output_share",
    outputShare?: number
  ): string {
    if (volumeMode === "output_share" && outputShare != null) {
      return t("termsVolumeShare", {
        pct: Math.round(outputShare * 100),
        cap: Math.round(volumeCap),
      });
    }
    return t("termsVolumeFixed", { cap: Math.round(volumeCap) });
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
        setStatus({ tone: "err", text: json.error ?? t("poolUpdateError") });
        return;
      }
      setPoolState((prev) => ({ ...prev, [sector._id]: nextEnabled }));
      const site = sector.displayName || sector.stateName;
      setStatus({
        tone: "ok",
        text: nextEnabled ? t("poolUpdatedOn", { site }) : t("poolUpdatedOff", { site }),
      });
      onRefresh();
    } catch {
      setStatus({ tone: "err", text: t("poolNetworkError") });
    } finally {
      setPoolBusyId(null);
    }
  }

  async function handlePropose(e: React.FormEvent) {
    e.preventDefault();
    if (!composer.counterpartyCorpId) {
      setStatus({ tone: "err", text: t("selectCounterpartyError") });
      return;
    }
    const target = counterparties.find((c) => c.corpId === composer.counterpartyCorpId);
    const isShare = composer.volumeChoice !== "fixed";
    const outputShare = composer.volumeChoice === "share_100" ? 1 : 0.5;
    const rawCap = isShare
      ? Math.max(100, Math.round((target?.estimatedUnitsPerDay || 500) * outputShare))
      : Math.max(1, Math.round(Number(composer.fixedUnits) || 0));

    if (!Number.isFinite(rawCap) || rawCap <= 0) {
      setStatus({ tone: "err", text: t("positiveVolumeError") });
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
        setStatus({ tone: "err", text: json.error ?? t("proposeError") });
        return;
      }
      setStatus({
        tone: "ok",
        text: t("proposeSuccess", { counterparty: target?.name ?? t("counterpartyFallback") }),
      });
      await loadAgreements();
      onRefresh();
    } catch {
      setStatus({ tone: "err", text: t("proposeNetworkError") });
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
        setStatus({ tone: "err", text: json.error ?? t("updateError") });
        return;
      }
      setStatus({
        tone: "ok",
        text: action === "accept" ? t("acceptedSuccess") : t("updatedSuccess"),
      });
      await loadAgreements();
      onRefresh();
    } catch {
      setStatus({ tone: "err", text: t("updateNetworkError") });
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
          {retailV2Enabled ? t("headingRetailV2") : t("headingLegacy")}
        </h2>
        <p className="mt-1 text-body-sm text-muted">
          {retailV2Enabled ? t("descriptionRetailV2") : t("descriptionLegacy")}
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
          <div className="text-body-sm font-semibold">{t("poolHeading")}</div>
          <p className="text-body-sm text-muted">{t("poolDescription")}</p>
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
                    {isBusy ? t("poolSaving") : enabled ? t("poolToggleOn") : t("poolToggleOff")}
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
              <span className="font-semibold">{t("composerHeading")}</span>
              <div className="flex gap-1.5">
                {(
                  [
                    { id: "buyer" as const, label: t("roleBuy") },
                    { id: "seller" as const, label: t("roleSell") },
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
                <span className="block font-medium">{t("commodityLabel")}</span>
                <select
                  aria-label={t("commodityAria")}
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
                    {retailRouted ? t("commodityHintRetail") : t("commodityHintDirect")}
                  </span>
                )}
              </label>

              <label className="space-y-1">
                <span className="block font-medium">
                  {composer.role === "buyer"
                    ? t("counterpartyLabelSupplier")
                    : t("counterpartyLabelBuyer")}
                </span>
                <select
                  aria-label={t("counterpartyAria")}
                  value={composer.counterpartyCorpId}
                  onChange={(e) =>
                    setComposer((prev) => ({ ...prev, counterpartyCorpId: e.target.value }))
                  }
                  className="h-9 w-full rounded-md border border-card-border bg-surface px-2 text-foreground"
                >
                  {counterparties.length === 0 ? (
                    <option value="">{t("noCounterparties")}</option>
                  ) : (
                    counterparties.map((c) => (
                      <option key={c.corpId} value={c.corpId}>
                        {c.name}
                        {c.ticker ? ` (${c.ticker})` : ""}
                        {c.isNpp ? ` ${t("counterpartyNppTag")}` : ""} (
                        {t("counterpartyPerDay", { units: c.estimatedUnitsPerDay })}
                        {c.sellThrough != null
                          ? t("counterpartyFill", { pct: Math.round(c.sellThrough * 100) })
                          : ""}
                        {c.glutDiscountLikelyAccepted ? t("counterpartyGlutHint") : ""})
                      </option>
                    ))
                  )}
                </select>
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <span className="block font-medium">{t("volumeLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "share_100" as const, label: t("volumeShare100") },
                      { id: "share_50" as const, label: t("volumeShare50") },
                      { id: "fixed" as const, label: t("volumeFixed") },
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
                    aria-label={t("volumeFixedAria")}
                    value={composer.fixedUnits}
                    onChange={(e) =>
                      setComposer((prev) => ({ ...prev, fixedUnits: e.target.value }))
                    }
                    className="mt-1 h-8 w-36 rounded-md border border-card-border bg-surface px-2"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <span className="block font-medium">{t("priceLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {PRICE_PRESETS.map((p) => (
                    <button
                      key={p.labelKey}
                      type="button"
                      onClick={() => setComposer((prev) => ({ ...prev, pricePremium: p.value }))}
                      className={`rounded-md border px-2.5 py-1 ${
                        Math.abs(composer.pricePremium - p.value) < 1e-6
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-card-border text-muted"
                      }`}
                    >
                      {t(p.labelKey)}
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
                {busy ? t("submitSending") : t("submitSend")}
              </button>
            </div>
          </form>

          {agreements.length > 0 && (
            <div className="space-y-2">
              <div className="text-body-sm font-semibold">
                {t("activeListHeading", { count: agreements.length })}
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
                          (
                          {isSupplier
                            ? t("directionSellingTo", { peer: peerName })
                            : t("directionBuyingFrom", { peer: peerName })}
                          )
                        </span>
                        <div className="text-muted">
                          {vol} | {price} |{" "}
                          <span className="capitalize">{t(STATUS_KEY[a.status])}</span>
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
                            {t("actionAccept")}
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
                                ? t("actionDecline")
                                : t("actionWithdraw")
                              : t("actionCancel")}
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
