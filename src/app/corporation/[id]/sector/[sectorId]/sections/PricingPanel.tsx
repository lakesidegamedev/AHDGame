"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { InfoTooltip } from "@/components/InfoTooltip";
import { SmallButton } from "@/components/corporation/dense/DenseKit";
import { PricingSliders, targetLabel } from "@/components/corporation/ceo/controls/PricingSliders";
import { GOUGE_JUMP } from "@/lib/market/brandLoyalty";
import { postedPriceRatio, type PricingSetting } from "@/lib/corporations/rules/controlPanel";
import { projectPricingPosture } from "@/lib/corporations/rules/pricingProjection";
import type { PlantsData, PricingData } from "../types";
import { apiErrorText } from "@/lib/errors/catalog";
import { ownSiteLabel } from "@/lib/corporations/ownSiteDeliveries";
import { useCurrency } from "@/contexts/CurrencyContext";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { fmtUnits } from "../lib/plants";
import { buildSectorWhyChangedReceipt } from "@/lib/economy/rules/whyChangedReceipt";
import { WhyChangedCard } from "@/components/economy/WhyChangedCard";

const MARKET_PRICING: PricingSetting = {
  target: 0,
  floor: null,
  tolerance: "quick",
  inputs: "normal",
};

function fmtPctSigned(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%`;
}

interface PricingPanelProps {
  corporationId: string;
  sectorId: string;
  isCeo: boolean;
  /** Allows pricing overrides (e.g. controlling parent CEO) without unlocking CEO-only site rules. */
  canEditPricing?: boolean;
  pricing: PricingData;
  /** Sector operating profit (negative = losing money on current run). */
  operatingProfit?: number | null;
  /** True when the plant is already mothballed. */
  isMothballed?: boolean;
  /** Folded sales & supply rules (replaces standalone SupplyPriorityPanel & InventoryPanel). */
  sellOutsideFirst?: boolean;
  inventory?: NonNullable<PlantsData["truth"]>["inventory"];
  sectorLabel?: string;
  /** Called after a pricing save succeeds (carries parent protection turn if stamped). */
  onPricingSaved?: (pricingProtectedUntilTurn?: number) => void;
}

/**
 * How one site prices its goods and buys its inputs: the same sliders the CEO
 * has for the whole company, what the draft is expected to sell, and the
 * folded sales and supply rules.
 */
export default function PricingPanel({
  corporationId,
  sectorId,
  isCeo,
  canEditPricing,
  pricing,
  operatingProfit,
  isMothballed,
  sellOutsideFirst,
  inventory,
  sectorLabel = "This sector",
  onPricingSaved,
}: PricingPanelProps) {
  const allowPricingEdit = canEditPricing ?? isCeo;
  const supplyText = useTranslations("corporations.internalSupply");
  const priorityText = useTranslations("corporations.sectorSupplyPriority");
  const { formatAmount, formatPrice } = useCurrency();

  const [saved, setSaved] = useState<PricingSetting>(pricing.setting ?? MARKET_PRICING);
  const [draft, setDraft] = useState<PricingSetting>(saved);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  // Folded Sales & supply rules state (override resets automatically when prop updates).
  const propOutsideFirst = sellOutsideFirst === true;
  const [outsideOverride, setOutsideOverride] = useState<{ prop: boolean; val: boolean } | null>(
    null
  );
  const outsideFirst =
    outsideOverride && outsideOverride.prop === propOutsideFirst
      ? outsideOverride.val
      : propOutsideFirst;
  const [outsideSaving, setOutsideSaving] = useState(false);
  const [outsideError, setOutsideError] = useState<string | null>(null);

  const propStockpile = inventory?.runFullToStockpile === true;
  const [stockpileOverride, setStockpileOverride] = useState<{
    prop: boolean;
    val: boolean;
  } | null>(null);
  const stockpileEnabled =
    stockpileOverride && stockpileOverride.prop === propStockpile
      ? stockpileOverride.val
      : propStockpile;
  const [stockpileSaving, setStockpileSaving] = useState(false);
  const [stockpileError, setStockpileError] = useState<string | null>(null);

  const moved = (Object.keys(draft) as (keyof PricingSetting)[]).filter(
    (key) => draft[key] !== saved[key]
  );

  const save = async () => {
    setSaving(true);
    setMessage("");
    setIsError(false);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/sectors/${sectorId}/pricing`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(moved.map((key) => [key, draft[key]]))),
      });
      const data = (await res.json()) as {
        error?: string;
        setting?: PricingSetting;
        pricingProtectedUntilTurn?: number;
      };
      if (!res.ok) {
        setIsError(true);
        setMessage(apiErrorText(data, "Failed to update pricing"));
        return;
      }
      const next = data.setting ?? draft;
      setSaved(next);
      setDraft(next);
      onPricingSaved?.(data.pricingProtectedUntilTurn);
      setMessage("Saved. It takes effect next turn.");
    } catch {
      setIsError(true);
      setMessage("Network error");
    } finally {
      setSaving(false);
    }
  };

  const toggleSellOutside = async () => {
    const next = !outsideFirst;
    setOutsideSaving(true);
    setOutsideError(null);
    try {
      const res = await fetch(
        `/api/corporations/${corporationId}/sectors/${sectorId}/supply-priority`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sellOutsideFirst: next }),
        }
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(apiErrorText(data, priorityText("failed")));
      }
      setOutsideOverride({ prop: propOutsideFirst, val: next });
    } catch (e) {
      setOutsideError(e instanceof Error ? e.message : priorityText("failed"));
    } finally {
      setOutsideSaving(false);
    }
  };

  const toggleStockpile = async () => {
    const next = !stockpileEnabled;
    setStockpileSaving(true);
    setStockpileError(null);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/sectors/${sectorId}/stockpile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runFullToStockpile: next, stockpileUnsold: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(apiErrorText(data, "Failed to update stockpiling"));
      }
      setStockpileOverride({ prop: propStockpile, val: next });
    } catch (e) {
      setStockpileError(e instanceof Error ? e.message : "Failed to update stockpiling");
    } finally {
      setStockpileSaving(false);
    }
  };

  const sold = pricing.soldFraction;
  const settled = pricing.salesBasis === "settlement";
  const estimate = pricing.salesBasis === "estimate";
  const ownSite = pricing.ownSiteFraction ?? 0;
  const used = Math.min(1, (sold ?? 0) + ownSite);
  const ownSiteText = ownSiteLabel(ownSite);

  const norm = pricing.brandPostureNorm;
  const losesLoyalty = norm != null && draft.target / 100 > norm + GOUGE_JUMP;

  if (!allowPricingEdit) {
    return (
      <p className="text-body text-muted">
        {pricing.posture
          ? `This sector aims to sell at ${targetLabel(Math.round(pricing.posture * 100))}.`
          : "This sector aims to sell at the market price."}
      </p>
    );
  }

  // A price moves toward its target over several turns. When the market falls
  // faster, the site asks more than buyers pay without anyone having chosen it.
  const askRows = (pricing.asks ?? []).filter(
    (a) => a.marketUnitPrice != null && a.marketUnitPrice > 0 && a.askingUnitPrice > 0
  );
  const lastAsk = (() => {
    let weight = 0;
    let ask = 0;
    let market = 0;
    for (const a of askRows) {
      const w = a.offeredUnits && a.offeredUnits > 0 ? a.offeredUnits : 1;
      weight += w;
      ask += a.askingUnitPrice * w;
      market += (a.marketUnitPrice as number) * w;
    }
    if (!(weight > 0) || !(market > 0)) return null;
    return { pct: ((ask - market) / market) * 100, ask: ask / weight, market: market / weight };
  })();
  const askedOverTarget =
    lastAsk != null && lastAsk.pct >= Math.max(0, saved.target) + 2 && saved.floor === null;

  const untouched = moved.length === 0;
  const projectionInputs = (pricing.asks ?? [])
    .filter((a) => (a.marketUnitPrice ?? a.askingUnitPrice) > 0 && (a.offeredUnits ?? 0) > 0)
    .map((a) => {
      const row = {
        commodity: a.commodity,
        label: COMMODITY_LABELS[a.commodity as CommodityType] ?? a.commodity,
        marketUnitPrice: a.marketUnitPrice ?? a.askingUnitPrice,
        paidUnitPrice: a.paidUnitPrice,
        unitCost: a.unitCost ?? null,
        offeredUnits: a.offeredUnits ?? 0,
        soldUnits: a.soldUnits ?? 0,
        bookDemandRatio: a.bookDemandRatio ?? null,
        stockUnits: inventory?.byCommodity.find((s) => s.commodity === a.commodity)?.units ?? 0,
      };
      return untouched
        ? row
        : { ...row, askUnitPrice: row.marketUnitPrice * postedPriceRatio(row, draft) };
    });
  const projection =
    projectionInputs.length > 0
      ? projectPricingPosture({ outputs: projectionInputs, posture: null })
      : null;
  const single = projectionInputs.length === 1 ? projectionInputs[0] : null;
  const priceRatio = projection?.avgPriceRatio ?? 1;

  const queueHeadline =
    priceRatio > 1.02 ? "Sells last" : priceRatio < 0.98 ? "Sells first" : "Sells with the rest";
  const queueSub = losesLoyalty
    ? "This sharp price hike will damage brand loyalty."
    : priceRatio > 1.02
      ? "You earn more on each unit, but cheaper rivals sell before you."
      : priceRatio < 0.98
        ? "You sell before rivals who ask more, and earn less on each unit."
        : "Same price as most rivals.";

  const showRulesFooter = isCeo && (sellOutsideFirst !== undefined || inventory !== undefined);
  const isStorableSector = inventory?.hasStorableOutput !== false;
  const projectionDisplayRows = (projection?.rows ?? []).map((r) => {
    const lastAskRow = untouched
      ? pricing.asks?.find(
          (a) =>
            a.commodity === r.commodity &&
            a.marketUnitPrice != null &&
            a.marketUnitPrice > 0 &&
            a.askingUnitPrice > 0
        )
      : undefined;
    const askShown = lastAskRow ? lastAskRow.askingUnitPrice : r.newAsk;
    const askVsMarketPct = lastAskRow
      ? ((lastAskRow.askingUnitPrice - r.marketUnitPrice) / r.marketUnitPrice) * 100
      : r.vsMarketPct;
    const askTone =
      Math.abs(askVsMarketPct) < 0.5
        ? "text-muted"
        : askVsMarketPct > 0
          ? "text-warning"
          : "text-success";
    const profitTone =
      r.unitCost == null ? "text-muted" : r.estProfit >= 0 ? "text-success" : "text-error";
    return { ...r, askShown, askVsMarketPct, askTone, profitTone };
  });

  return (
    <div
      id="sector-pricing"
      className="scroll-mt-16 space-y-5 rounded-xl border border-card-border bg-card p-4 sm:p-6"
    >
      {/* Header: title, current target and what it means */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-heading font-bold text-foreground">Pricing &amp; sales</h2>
            <span className="rounded-md border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-muted">
              {targetLabel(saved.target)}
            </span>
            <InfoTooltip
              width={290}
              trigger={
                <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                  ?
                </span>
              }
            >
              <p className="text-body-sm text-muted">
                Your target follows the market price each turn. Cheaper sellers find buyers first.
              </p>
            </InfoTooltip>
          </div>
          {sold != null && (
            <InfoTooltip
              trigger={
                <span
                  className={`inline-block cursor-help text-body-sm font-semibold tabular-nums underline decoration-dotted underline-offset-2 ${
                    used >= 0.995 ? "text-success" : used >= 0.7 ? "text-warning" : "text-error"
                  }`}
                >
                  {Math.round(sold * 100)}% sold of units offered last turn (all outputs)
                  {ownSiteText ? `, ${ownSiteText}` : ""}
                  {estimate ? " (market estimate)" : ""}
                </span>
              }
              width={270}
            >
              <p className="text-body-sm text-muted">
                Share of offered units that found an outside buyer last turn, weighted across all
                outputs. Cheaper sellers fill first.
                {ownSiteText
                  ? " Output sent to your own sites is not a sale and is counted separately."
                  : ""}
                {estimate
                  ? " This plant has no settled sales record yet, so this is the market's estimate."
                  : ""}
              </p>
            </InfoTooltip>
          )}
        </div>
      </div>

      {/* Operating loss banner */}
      {operatingProfit != null && operatingProfit < 0 && !isMothballed && (
        <div
          role="status"
          className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-body-sm text-foreground"
        >
          <span className="font-semibold">Operating at a loss.</span>{" "}
          {ownSite > 0
            ? `It hands ${Math.round(ownSite * 100)}% of its output to your other sites for free, so this is not its full worth to your company.`
            : "Set a lowest price below to stop selling under cost, or raise your tolerance for cheaper inputs only."}
          {isCeo && ownSite <= 0 && (
            <>
              {" "}
              You can also <span className="font-semibold">Mothball</span> it from the Overview tab.
              It keeps its plants and stops spending.
            </>
          )}
        </div>
      )}

      {/* 5-Second Receipt: top 3 plain-English drivers for this plant */}
      <WhyChangedCard
        receipt={buildSectorWhyChangedReceipt({
          soldFraction: sold,
          operatingProfit,
          pricingPosture: saved.target / 100,
          runFullToStockpile: stockpileEnabled,
          marketSupply: pricing.localMarketBalance?.supply ?? null,
          marketDemand: pricing.localMarketBalance?.demand ?? null,
          marketScopeLabel: pricing.localMarketBalance?.scope ?? null,
        })}
      />

      <div className="space-y-5">
        <PricingSliders
          value={draft}
          saved={saved}
          onChange={(patch) => {
            setMessage("");
            setDraft((current) => ({ ...current, ...patch }));
          }}
          good={
            single
              ? { ...single, usualPricePct: norm != null ? Math.round(norm * 100) : null }
              : null
          }
          inputShare={pricing.inputShare ?? null}
          disabled={saving}
        />
        {(moved.length > 0 || message) && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {message && (
              <span
                className={`text-body-sm font-medium ${isError ? "text-error" : "text-success"}`}
                role="status"
              >
                {message}
              </span>
            )}
            {moved.length > 0 && (
              <>
                <SmallButton disabled={saving} onClick={() => setDraft(saved)}>
                  Undo
                </SmallButton>
                <SmallButton tone="primary" disabled={saving} onClick={() => void save()}>
                  {saving ? "Saving" : "Save pricing"}
                </SmallButton>
              </>
            )}
          </div>
        )}

        {/* Live 3-tile posture effect summary */}
        {projection && (
          <div
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
            data-testid="pricing-projection-summary"
          >
            <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 p-3">
              <span className="block text-body-sm text-muted">Est. outside sales</span>
              <p
                className={`text-body font-bold tabular-nums ${
                  projection.totalFillPct >= 95
                    ? "text-success"
                    : projection.totalFillPct >= 65
                      ? "text-warning"
                      : "text-error"
                }`}
              >
                {fmtUnits(projection.totalEstSold)} / {fmtUnits(projection.totalOffered)} u ·{" "}
                {Math.round(projection.totalFillPct)}%
              </p>
              <p className="text-body-sm tabular-nums text-muted">
                {Math.abs(projection.unitsDiff) < 0.5
                  ? "Matches last turn"
                  : `${projection.unitsDiff > 0 ? "+" : ""}${fmtUnits(projection.unitsDiff)} u (${fmtPctSigned(projection.unitsDiffPct)})`}
              </p>
            </div>

            <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 p-3">
              <div className="flex items-center gap-1 text-body-sm">
                <span className="text-muted">
                  {projection.hasUnitCosts ? "Est. outside profit" : "Est. outside revenue"}
                </span>
                <InfoTooltip
                  width={260}
                  trigger={
                    <span className="cursor-help border-b border-dotted border-muted/50 text-muted">
                      ?
                    </span>
                  }
                >
                  <p className="text-body-sm text-muted">
                    Estimated outside revenue minus production cost of all offered units, holding
                    rival prices at last turn&apos;s level.
                  </p>
                </InfoTooltip>
              </div>
              <p
                className={`text-body font-bold tabular-nums ${
                  (projection.hasUnitCosts
                    ? projection.totalEstProfit
                    : projection.totalEstRevenue) >= 0
                    ? "text-success"
                    : "text-error"
                }`}
              >
                {formatAmount(
                  projection.hasUnitCosts ? projection.totalEstProfit : projection.totalEstRevenue
                )}
                /turn
              </p>
              <p
                className={`text-body-sm tabular-nums ${
                  Math.abs(projection.hasUnitCosts ? projection.profitDiff : projection.revDiff) < 1
                    ? "text-muted"
                    : (projection.hasUnitCosts ? projection.profitDiff : projection.revDiff) > 0
                      ? "text-success"
                      : "text-error"
                }`}
              >
                {Math.abs(projection.hasUnitCosts ? projection.profitDiff : projection.revDiff) < 1
                  ? "Matches last turn"
                  : `${(projection.hasUnitCosts ? projection.profitDiff : projection.revDiff) > 0 ? "+" : "-"}${formatAmount(
                      Math.abs(projection.hasUnitCosts ? projection.profitDiff : projection.revDiff)
                    )}/turn vs last turn`}
              </p>
            </div>

            <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 p-3">
              <span className="block text-body-sm text-muted">Against rivals</span>
              <p className="text-body font-bold text-primary">{queueHeadline}</p>
              <p className="text-body-sm text-muted">{queueSub}</p>
            </div>
          </div>
        )}

        {projection &&
          priceRatio > 1 &&
          projection.unitsDiff < -0.5 &&
          projection.profitDiff < -1 && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-body-sm text-foreground">
              <span className="font-semibold">A higher price loses sales:</span> buyers move to
              cheaper rivals, cutting estimated sales by{" "}
              <span className="font-semibold tabular-nums">
                {fmtUnits(Math.abs(projection.unitsDiff))} u
              </span>{" "}
              and profit by{" "}
              <span className="font-semibold tabular-nums">
                {formatAmount(Math.abs(projection.profitDiff))}/turn
              </span>
              .
            </div>
          )}
        {askedOverTarget && lastAsk && (
          <div
            data-testid="pricing-asked-over-target"
            className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-body-sm text-foreground"
          >
            <span className="font-semibold">Last turn&apos;s price was above your target:</span> you
            asked <span className="font-semibold tabular-nums">{formatPrice(lastAsk.ask)}</span>{" "}
            while buyers here paid{" "}
            <span className="font-semibold tabular-nums">{formatPrice(lastAsk.market)}</span> on
            average ({fmtPctSigned(lastAsk.pct)}). A price moves a few percent a turn, so it is
            still catching up with a falling market. A lower target sells more now.
          </div>
        )}
      </div>

      {/* Per-output projection: stacked cards on phones, 6-col table from sm up */}
      {projection && projectionDisplayRows.length > 0 ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
            <span className="font-semibold uppercase tracking-wider text-muted">
              Projected price, sales &amp; profit by output
            </span>
            <span className="text-muted">Assumes rivals hold last turn&apos;s asks</span>
          </div>
          <div className="space-y-2.5 sm:hidden" data-testid="pricing-projection-cards">
            {projectionDisplayRows.map((r) => (
              <div
                key={r.commodity}
                className="space-y-2 rounded-lg border border-card-border bg-background/50 p-3 text-body-sm tabular-nums"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="block font-semibold text-foreground">{r.label}</span>
                    <span className="text-muted">{r.marketTag} market</span>
                  </div>
                  <div className="text-right">
                    <span className="block text-muted">Est. profit</span>
                    <span className={`font-semibold ${r.profitTone}`}>
                      {r.unitCost != null ? formatAmount(r.estProfit) : "n/a"}
                    </span>
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                  <div>
                    <dt className="text-muted">Market / Cost</dt>
                    <dd className="text-foreground">{formatPrice(r.marketUnitPrice)}</dd>
                    <dd className="text-muted">
                      {r.unitCost != null ? `Cost ${formatPrice(r.unitCost)}` : "Cost n/a"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Your ask</dt>
                    <dd className="font-semibold text-foreground">{formatPrice(r.askShown)}</dd>
                    <dd className={r.askTone}>{fmtPctSigned(r.askVsMarketPct)} vs mkt</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Est. units sold</dt>
                    <dd className="font-semibold text-foreground">
                      {fmtUnits(r.estSoldUnits)} / {fmtUnits(r.offeredUnits)}
                    </dd>
                    <dd className="text-muted">{Math.round(r.fillPct)}% fill</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Est. revenue</dt>
                    <dd className="font-semibold text-foreground">{formatAmount(r.estRevenue)}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
          <div className="hidden overflow-x-auto rounded-lg border border-card-border sm:block">
            <table
              className="w-full min-w-[580px] border-collapse text-body-sm"
              aria-label="Projected pricing by output"
            >
              <thead>
                <tr className="border-b border-card-border bg-background/60 uppercase tracking-wider text-muted">
                  <th className="px-3 py-2 text-left font-semibold">Output</th>
                  <th className="px-2 py-2 text-right font-semibold">Market / Cost</th>
                  <th className="px-2 py-2 text-right font-semibold">Your ask</th>
                  <th className="px-2 py-2 text-right font-semibold">Est. units sold</th>
                  <th className="px-2 py-2 text-right font-semibold">Est. revenue</th>
                  <th className="px-3 py-2 text-right font-semibold">Est. profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border/50 tabular-nums">
                {projectionDisplayRows.map((r) => (
                  <tr key={r.commodity}>
                    <td className="px-3 py-2">
                      <span className="block font-semibold text-foreground">{r.label}</span>
                      <span className="text-muted">{r.marketTag} market</span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <span className="block text-foreground">
                        {formatPrice(r.marketUnitPrice)}
                      </span>
                      <span className="block text-muted">
                        {r.unitCost != null ? `Cost ${formatPrice(r.unitCost)}` : "Cost n/a"}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <span className="block font-semibold text-foreground">
                        {formatPrice(r.askShown)}
                      </span>
                      <span className={`block ${r.askTone}`}>
                        {fmtPctSigned(r.askVsMarketPct)} vs mkt
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <span className="block font-semibold text-foreground">
                        {fmtUnits(r.estSoldUnits)} / {fmtUnits(r.offeredUnits)}
                      </span>
                      <span className="block text-muted">{Math.round(r.fillPct)}% fill</span>
                    </td>
                    <td className="px-2 py-2 text-right font-semibold text-foreground">
                      {formatAmount(r.estRevenue)}
                    </td>
                    <td className={`px-3 py-2 text-right font-semibold ${r.profitTone}`}>
                      {r.unitCost != null ? formatAmount(r.estProfit) : "n/a"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        pricing.asks &&
        pricing.asks.length > 0 && (
          <ul className="space-y-1 text-body-sm" aria-label="Asking prices last turn">
            {pricing.asks.map((a) => (
              <li key={a.commodity} className="flex flex-wrap justify-between gap-3 tabular-nums">
                <span className="text-muted">
                  {COMMODITY_LABELS[a.commodity as CommodityType] ?? a.commodity}
                </span>
                <span>
                  asked{" "}
                  <span className="font-semibold text-foreground">
                    {formatPrice(a.askingUnitPrice)}
                  </span>
                  {a.paidUnitPrice != null && (
                    <>
                      , paid{" "}
                      <span className="font-semibold text-foreground">
                        {formatPrice(a.paidUnitPrice)}
                      </span>
                    </>
                  )}
                  {a.marketUnitPrice != null && (
                    <>
                      , market price{" "}
                      <span className="font-semibold text-foreground">
                        {formatPrice(a.marketUnitPrice)}
                      </span>
                    </>
                  )}
                  {a.priceFloor && (
                    <span className="block text-muted">
                      {a.priceFloor.unitCost == null
                        ? "Your lowest price starts after the first run, once there is a cost to go by."
                        : a.priceFloor.held
                          ? `Held at your lowest price: ${formatPrice(a.priceFloor.unitCost)} to make${a.priceFloor.markup > 0 ? ` plus ${Math.round(a.priceFloor.markup * 100)}%` : ""}.`
                          : `Above your lowest price of ${formatPrice(a.priceFloor.unitCost * (1 + a.priceFloor.markup))}.`}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )
      )}

      {/* Paid vs asking price footer */}
      <div className="flex items-center justify-between border-t border-card-border pt-3 text-body">
        <InfoTooltip
          trigger={
            <span className="cursor-default border-b border-dotted border-muted/40 text-muted">
              {settled
                ? "Paid against asking price (last turn)"
                : `Clearing result (last turn${estimate ? ", market estimate" : ""})`}
            </span>
          }
          width={300}
        >
          {settled ? (
            <p className="text-body-sm text-muted">
              What this plant was paid last turn, against what the units it offered for outside sale
              would have earned at its asking price. Output sent to your own sites is left out.
              {sold != null ? ` ${Math.round(sold * 100)}% of what it offered sold.` : ""}
            </p>
          ) : (
            <p className="text-body-sm text-muted">
              Realized revenue = sold share × your posted price × the market price level.
              {pricing.effectivePosture != null && (
                <>
                  {" "}
                  Price used:{" "}
                  <span className="font-medium tabular-nums text-foreground">
                    {targetLabel(Math.round(pricing.effectivePosture * 100))}
                  </span>
                  .
                </>
              )}
            </p>
          )}
        </InfoTooltip>
        <span
          className={`font-bold tabular-nums ${
            pricing.clearingFactor == null || Math.abs(pricing.clearingFactor - 1) < 0.005
              ? "text-muted"
              : pricing.clearingFactor > 1
                ? "text-success"
                : "text-error"
          }`}
        >
          {pricing.clearingFactor == null ? "n/a" : `×${pricing.clearingFactor.toFixed(2)}`}
        </span>
      </div>

      {pricing.clearingFactor == null && (
        <p className="text-body-sm italic text-muted">
          {settled
            ? "Nothing was offered for outside sale last turn."
            : "Clearing figures appear after the next turn."}
        </p>
      )}

      {/* Folded Sales & supply rules footer */}
      {showRulesFooter && (
        <div className="space-y-3 border-t border-card-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
            <span className="font-semibold uppercase tracking-wider text-muted">
              Sales &amp; supply rules
            </span>
            <Link
              className="font-medium text-primary hover:underline"
              href={`/corporation/${corporationId}?tab=ceo#ceo-internal-supply`}
            >
              {supplyText("pricingLink")} →
            </Link>
          </div>

          <div className="divide-y divide-card-border/60 rounded-lg border border-card-border bg-background/40">
            {sellOutsideFirst !== undefined && (
              <div className="px-3.5 py-3">
                <label className="flex cursor-pointer items-start justify-between gap-3">
                  <span>
                    <span className="block text-body-sm font-semibold text-foreground">
                      {priorityText("label")}
                    </span>
                    <span className="mt-0.5 block text-body-sm text-muted">
                      {priorityText("help")}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={outsideFirst}
                    disabled={outsideSaving}
                    onChange={() => void toggleSellOutside()}
                    className="mt-1 h-4 w-4 shrink-0 accent-primary"
                  />
                </label>
                {outsideError && (
                  <p role="alert" className="mt-1.5 text-body-sm text-error">
                    {outsideError}
                  </p>
                )}
              </div>
            )}

            {inventory !== undefined &&
              (isStorableSector ? (
                <div className="space-y-2 px-3.5 py-3">
                  <label className="flex cursor-pointer items-start justify-between gap-3">
                    <span>
                      <span className="block text-body-sm font-semibold text-foreground">
                        Run full &amp; stockpile unsold goods
                      </span>
                      <span className="mt-0.5 block text-body-sm text-muted">
                        Keep running active capacity in full even through gluts or losses and store
                        unsold storable output in your warehouse (pays carry and spoilage).
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={stockpileEnabled}
                      disabled={stockpileSaving}
                      onChange={() => void toggleStockpile()}
                      className="mt-1 h-4 w-4 shrink-0 accent-primary"
                    />
                  </label>
                  {stockpileError && (
                    <p role="alert" className="text-body-sm text-error">
                      {stockpileError}
                    </p>
                  )}
                  {inventory.heldUnits > 0 && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-card-border bg-card/70 px-3 py-1.5 text-body-sm tabular-nums text-muted">
                      <span>
                        Warehouse:{" "}
                        <strong className="text-foreground">
                          {fmtUnits(inventory.heldUnits)} units
                        </strong>{" "}
                        ({formatAmount(inventory.heldValueAnchor)})
                      </span>
                      {inventory.byCommodity.map((row) => (
                        <span key={row.commodity}>
                          {COMMODITY_LABELS[row.commodity as CommodityType] ?? row.commodity}:{" "}
                          {fmtUnits(row.units)}
                        </span>
                      ))}
                      {inventory.drainedUnits > 0 && (
                        <span>Sold {fmtUnits(inventory.drainedUnits)} last turn</span>
                      )}
                      {inventory.spoiledUnits > 0 && (
                        <span>Spoiled {fmtUnits(inventory.spoiledUnits)} last turn</span>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-body-sm text-muted">
                  <span>
                    Stockpiling not applicable: {sectorLabel} produces services, which cannot be
                    warehoused.
                  </span>
                  <span className="rounded border border-card-border px-1.5 py-0.5">
                    Service sector
                  </span>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
