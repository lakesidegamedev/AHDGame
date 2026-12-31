"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CommodityData } from "@/app/country/[code]/stockmarket/types";
import { PanelState, pctText, toneClass, vsBasePct } from "./marketUi";
import { atPriceCap, compareByDistanceFromBase } from "@/lib/market/overviewPreview";
import { cappedGoodNote, cappedGoodTarget } from "@/lib/market/cappedGoodTarget";
import {
  balancePressure,
  premiumTrendSentence,
  scarcityMultFromAttribution,
} from "@/lib/market/priceBreakdownRules";
import { FUNDED_SCARCITY_MAX_MOVE } from "@/lib/market/scarcityDrift";
import { priceCapBasisText } from "@/lib/market/priceCapBasis";
import {
  classifyCommodityBalance,
  type CommodityBalanceKind,
} from "@/lib/market/rules/commodityBalance";
import { buildCommodityFlowBreakdown } from "@/lib/market/rules/commodityMarketRow";
import { PER_TURN } from "@/lib/commodities/perTurnUnits";
import { COMMODITY_ICONS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { formatCount, formatPercentDelta } from "@/lib/ui/numbers";
import { InfoTooltip } from "@/components/InfoTooltip";
import { Tooltip } from "@/components/ui/Tooltip";

interface BalanceDisplay {
  kind: CommodityBalanceKind;
  label: string;
  pillTone: string;
  barTone: string;
  deltaTone: string;
  title?: string;
  stock: number;
}

function balance(c: CommodityData): BalanceDisplay {
  const classified = classifyCommodityBalance({
    supply: c.globalSupply,
    demand: c.globalDemand,
    carriedStock: c.carriedStock,
  });
  if (classified.kind === "no-trade") {
    return {
      kind: "no-trade",
      label: "No trade",
      pillTone: "border-card-border bg-card-elevated text-muted",
      barTone: "bg-muted/50",
      deltaTone: "text-muted",
      stock: 0,
    };
  }
  // A good sold only inside each state has no world balance a plant can sell
  // into: name the states that are short instead of a world total.
  const local = c.stateShortage;
  if (local && local.tradingStates > 0) {
    const title = `Sold only inside each state: a plant sells to buyers in its own state, not the world. ${local.shortStates} of ${local.tradingStates} states trading it are short. The supply and demand totals add every state together.`;
    return local.shortStates > 0
      ? {
          kind: "short",
          label: `Short in ${local.shortStates} of ${local.tradingStates} states`,
          pillTone: "border-error/30 bg-error/10 text-error",
          barTone: "bg-error",
          deltaTone: "text-error",
          title,
          stock: classified.stock,
        }
      : {
          kind: "surplus",
          label: "Supplied in every state",
          pillTone: "border-success/30 bg-success/10 text-success",
          barTone: "bg-success",
          deltaTone: "text-success",
          title,
          stock: classified.stock,
        };
  }
  switch (classified.kind) {
    case "short":
      return {
        kind: "short",
        label: "Short",
        pillTone: "border-error/30 bg-error/10 text-error",
        barTone: "bg-error",
        deltaTone: "text-error",
        stock: classified.stock,
      };
    case "surplus":
      return {
        kind: "surplus",
        label: "Surplus",
        pillTone: "border-success/30 bg-success/10 text-success",
        barTone: "bg-success",
        deltaTone: "text-success",
        stock: classified.stock,
      };
    case "old-stock": {
      const title = classified.drawingDownStock
        ? `New output is below orders, but unsold stock still exceeds demand. New output is ${formatCount(classified.newSupply)} and ${formatCount(classified.stock)} of the supply is unsold stock from earlier turns.`
        : classified.totalRatio === null
          ? `No new orders. ${formatCount(classified.stock)} of the supply is unsold stock from earlier turns.`
          : `New output roughly matches orders. ${formatCount(classified.stock)} of the supply is unsold stock from earlier turns.`;
      return {
        kind: "old-stock",
        label: "Old stock left",
        pillTone: "border-success/30 bg-success/10 text-success",
        barTone: "bg-success",
        deltaTone: "text-success",
        title,
        stock: classified.stock,
      };
    }
    case "balanced":
      return {
        kind: "balanced",
        label: "Balanced",
        pillTone: "border-card-border bg-card-elevated text-muted",
        barTone: "bg-muted/60",
        deltaTone: "text-muted",
        ...(classified.drawingDownStock
          ? {
              title: `Orders are covered by ${formatCount(classified.stock)} of unsold stock from earlier turns; new output is ${formatCount(classified.newSupply)}.`,
            }
          : {}),
        stock: classified.stock,
      };
  }
}

const CAP_TITLE =
  "The price is at the highest level the market allows, so goods at the cap share the same figure.";

/** Tooltip for the price-vs-base cell: the stored scarcity premium and which way it is moving. */
export function premiumTitle(c: CommodityData): string | undefined {
  const mult = scarcityMultFromAttribution(c.priceAttribution ?? null);
  if (mult == null) return undefined;
  // The premium moves on what the price reads, not on the world supply shown.
  const supply = c.pricingSupply ?? c.globalSupply;
  const pressure = balancePressure(supply, c.pricingDemand ?? c.globalDemand);
  const leavesOut = c.globalSupply > supply * (1 + 1e-6);
  return `Scarcity premium ${mult.toFixed(2)}x on the base price. It builds up while a good is short and eases back at a set pace after supply catches up. ${premiumTrendSentence(pressure, FUNDED_SCARCITY_MAX_MOVE, leavesOut)}`;
}

function commodityBadgeCode(c: CommodityData): string {
  if (c.icon && c.icon.trim().length > 0) return c.icon;
  return COMMODITY_ICONS[c.commodity as CommodityType] ?? c.label.slice(0, 2).toUpperCase();
}

export function CommoditiesPanel({
  commodities,
  loading,
  error,
  supplyEnabled,
}: {
  commodities: CommodityData[] | null;
  loading: boolean;
  error: string;
  supplyEnabled: boolean;
}) {
  const { formatPrice, inputSymbol } = useCurrency();
  const [filter, setFilter] = useState("");
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return [...(commodities ?? [])]
      .filter((c) => !needle || c.label.toLowerCase().includes(needle))
      .sort(compareByDistanceFromBase);
  }, [commodities, filter]);

  return (
    <PanelState loading={loading} error={error} empty={(commodities ?? []).length === 0}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter commodities"
            aria-label="Filter commodities"
            className="h-8 w-full rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none sm:w-64"
          />
          <Link
            href="/commodity/shortages"
            className="text-body-sm font-medium text-primary hover:underline"
          >
            Regional shortages →
          </Link>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-body-sm text-muted">
          <p>
            Prices are world averages per unit, shown in {inputSymbol}. Click any commodity to open
            country prices and market detail.
          </p>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-error" aria-hidden="true" />
              Shortage
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-success" aria-hidden="true" />
              Glut / surplus
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-muted/60" aria-hidden="true" />
              Balanced supply
            </span>
          </div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-card-border bg-card shadow-card">
          <table className="w-full min-w-[780px] text-body">
            <thead>
              <tr className="border-b border-card-border bg-card-elevated/60 text-left text-body-sm text-muted">
                <th className="px-3 py-2.5 font-medium">Commodity</th>
                <th className="px-3 py-2.5 text-right font-medium">Price</th>
                <th className="px-3 py-2.5 text-right font-medium">
                  vs original base
                  <Tooltip content="Change from the original base price in world anchor units (same units for both prices, before inflation indexing), while Price converts to your selected currency. Hover 'At cap' badges for uncapped estimates." />
                </th>
                <th className="px-3 py-2.5 text-right font-medium">Last turn</th>
                <th className="px-3 py-2.5 text-right font-medium">
                  Yearly rate
                  <Tooltip content="Price change over the available history, expressed as a yearly rate." />
                </th>
                <th className="px-3 py-2.5 text-right font-medium">
                  World supply / demand per turn
                  <Tooltip content="Quantities per turn. The top bar shows supply and the bottom bar shows demand. Open a row for the volume breakdown." />
                </th>
                <th className="px-3 py-2.5 font-medium">Balance</th>
                {supplyEnabled && <th className="px-3 py-2.5 text-right font-medium">Offers</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border/50">
              {rows.map((c) => {
                const base = vsBasePct(c);
                const bal = balance(c);
                const isCapped = atPriceCap(c);
                const capTarget = isCapped ? cappedGoodTarget(c) : null;
                const capBasisLabel = isCapped ? priceCapBasisText(c.priceCapBasis) : null;
                const premNote = premiumTitle(c);
                const funded = c.nationalBalanceSource === "funded_book";
                const flow = buildCommodityFlowBreakdown({
                  globalSupply: c.globalSupply,
                  globalDemand: c.globalDemand,
                  carriedStock: c.carriedStock,
                  backgroundEconomy: c.backgroundEconomy,
                });
                const badgeCode = commodityBadgeCode(c);
                const hasBreakdownDetails =
                  flow.oldStock >= 0.5 ||
                  flow.backgroundSold >= 0.5 ||
                  flow.backgroundBought >= 0.5;
                const deltaLabel =
                  flow.balanceDeltaPct != null
                    ? formatPercentDelta(flow.balanceDeltaPct, 0)
                    : flow.totalSupply > 0
                      ? "No orders"
                      : "0%";

                return (
                  <tr
                    key={c.commodity}
                    className="group hover:bg-card-elevated/40 transition-colors"
                  >
                    <td className="px-3 py-2.5">
                      <Link
                        href={`/commodity/${c.commodity}`}
                        className="inline-flex items-center gap-2.5 min-w-0 max-w-full"
                      >
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md border px-1 font-mono text-body-sm font-bold leading-none transition-opacity group-hover:opacity-85 ${
                            c.colors || "border-card-border bg-card-elevated text-foreground"
                          }`}
                        >
                          {badgeCode}
                        </span>
                        <span className="truncate font-medium text-foreground group-hover:text-primary transition-colors">
                          {c.label}
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                      <span className="font-medium text-foreground">
                        {formatPrice(c.globalPrice)}
                      </span>
                      <span className="text-body-sm text-muted"> /{c.unit}</span>
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${toneClass(base)}`}
                      title={!isCapped ? premNote : undefined}
                    >
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <span className="font-medium">{pctText(base)}</span>
                        {isCapped && (
                          <InfoTooltip
                            width={280}
                            className="inline-flex items-center"
                            trigger={
                              <span className="inline-flex items-center rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-body-sm font-medium leading-none text-warning">
                                At cap
                              </span>
                            }
                          >
                            <div className="space-y-1.5 text-left text-body-sm text-foreground">
                              <p className="font-semibold text-warning">At price cap</p>
                              <p className="text-muted">{CAP_TITLE}</p>
                              {capBasisLabel && <p className="text-foreground">{capBasisLabel}</p>}
                              {capTarget && (
                                <p className="text-foreground">{cappedGoodNote(capTarget)}</p>
                              )}
                              {premNote && (
                                <p className="border-t border-card-border pt-1.5 text-muted">
                                  {premNote}
                                </p>
                              )}
                            </div>
                          </InfoTooltip>
                        )}
                      </div>
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${toneClass(c.lastTurnPriceChange)}`}
                    >
                      {pctText(c.lastTurnPriceChange)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${toneClass(c.priceChange)}`}
                    >
                      {pctText(c.priceChange)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      <InfoTooltip
                        width={280}
                        className="ml-auto block w-40"
                        trigger={
                          <div className="w-40 space-y-1 text-right">
                            <div className="flex items-baseline justify-between gap-2 text-body-sm">
                              <span className={`font-semibold ${bal.deltaTone}`}>{deltaLabel}</span>
                              <span className="text-muted">
                                {formatCount(flow.totalSupply)} / {formatCount(flow.totalDemand)}
                              </span>
                            </div>
                            <div className="space-y-0.5" aria-hidden="true">
                              <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-card-elevated">
                                {flow.bars.newSupplyPct + flow.bars.oldStockPct > 0 && (
                                  <div
                                    className={`h-full ${bal.barTone}`}
                                    style={{
                                      width: `${Math.min(100, flow.bars.newSupplyPct + flow.bars.oldStockPct)}%`,
                                    }}
                                  />
                                )}
                              </div>
                              <div className="flex h-1 w-full overflow-hidden rounded-full bg-card-elevated">
                                {flow.bars.demandPct > 0 && (
                                  <div
                                    className="h-full bg-foreground/20"
                                    style={{ width: `${flow.bars.demandPct}%` }}
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        }
                      >
                        <div className="space-y-2 text-left text-body-sm text-foreground">
                          <p className="text-muted">
                            {c.unit} {PER_TURN}
                          </p>
                          <div className="space-y-0.5">
                            <div className="flex items-center justify-between font-semibold">
                              <span>{funded ? "World offers" : "Estimated world supply"}</span>
                              <span className="tabular-nums">{formatCount(flow.totalSupply)}</span>
                            </div>
                            {hasBreakdownDetails && (
                              <>
                                <div className="flex items-center justify-between text-muted">
                                  <span>New producer output</span>
                                  <span className="tabular-nums">
                                    {formatCount(flow.producerNewOutput)}
                                  </span>
                                </div>
                                {flow.oldStock >= 0.5 && (
                                  <div className="flex items-center justify-between text-muted">
                                    <span>Old stock carried</span>
                                    <span className="tabular-nums">
                                      {formatCount(flow.oldStock)}
                                    </span>
                                  </div>
                                )}
                                {flow.backgroundSold >= 0.5 && (
                                  <div className="flex items-center justify-between text-muted">
                                    <span>Background economy supply</span>
                                    <span className="tabular-nums">
                                      {formatCount(flow.backgroundSold)}
                                    </span>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                          <div className="space-y-0.5 border-t border-card-border pt-1.5">
                            <div className="flex items-center justify-between font-semibold">
                              <span>
                                {funded ? "World first-choice orders" : "Estimated world demand"}
                              </span>
                              <span className="tabular-nums">{formatCount(flow.totalDemand)}</span>
                            </div>
                            {flow.backgroundBought >= 0.5 && (
                              <>
                                <div className="flex items-center justify-between text-muted">
                                  <span>Active buyers</span>
                                  <span className="tabular-nums">
                                    {formatCount(flow.activeBuyerDemand)}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-muted">
                                  <span>Background economy orders</span>
                                  <span className="tabular-nums">
                                    {formatCount(flow.backgroundBought)}
                                  </span>
                                </div>
                              </>
                            )}
                          </div>
                          <div className="flex items-center justify-between border-t border-card-border pt-1.5 font-medium">
                            <span className="text-muted">Net supply vs demand</span>
                            <span className={`tabular-nums ${bal.deltaTone}`}>
                              {flow.netUnits > 0 ? "+" : ""}
                              {formatCount(flow.netUnits)} ({deltaLabel})
                            </span>
                          </div>
                        </div>
                      </InfoTooltip>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-body-sm font-medium leading-snug ${bal.pillTone}`}
                        title={bal.title}
                      >
                        {bal.label}
                      </span>
                    </td>
                    {supplyEnabled && (
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <Link
                          href={`/commodity/${c.commodity}/offers`}
                          className="inline-flex h-7 items-center rounded-md border border-card-border bg-card-elevated px-2.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                        >
                          Offers
                        </Link>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </PanelState>
  );
}
