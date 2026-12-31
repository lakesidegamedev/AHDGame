"use client";

import { formatPercent } from "@/lib/ui/numbers";
import type { BuildDemandRow } from "@/lib/corporations/rules/fundedBuildDemand";
import { buildMarketReadout } from "@/lib/corporations/rules/buildMarketReadout";
import { COMMODITY_LABELS } from "@/lib/constants/commoditiesCore";
import { facilityPlural } from "@/lib/constants/facilityVocabulary";
import {
  CAPACITY_UNIT_LABEL,
  roomInPlantsLabel,
} from "@/components/corporation/plantsPresentation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Tooltip } from "@/components/Tooltip";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countriesCore";
import MarketPie from "../components/MarketPie";
import { playerSlotColor, NPP_ARC_COLOR } from "../lib/marketColors";
import type {
  Market,
  SectorData,
  CorporationRef,
  Financials,
  Competitor,
  CommodityFlow,
} from "../types";
import {
  UNSERVED_DEMAND_TEXT,
  unservedDemandReason,
} from "@/lib/corporations/rules/unservedDemandReason";

interface MarketPositionPanelProps {
  market: Market;
  sector: SectorData;
  corporation: CorporationRef;
  financials: Financials | null;
  /** Supply rows with last turn's settled sales, to say why paid orders stayed unfilled. */
  supplies?: readonly Pick<CommodityFlow, "commodity" | "settledSales" | "unsold">[];
  /** compact=true for sidebar use: larger chart, concise footer metrics */
  compact?: boolean;
  isOwner?: boolean;
  /** Clearing market mode is on (retained for caller compatibility). */
  clearingEnabled?: boolean;
  /** Capital market mode is on (retained for caller compatibility). */
  capitalEnabled?: boolean;
  /**
   * Estimated build room, in construction-capacity units: the measured unmet
   * demand after reserving existing unused capacity and queued builds.
   */
  room?: {
    demandGapUnits?: number;
    measuredDemandGapUnits?: number | null;
    roomHeldByOwnIdle?: boolean;
    buildDemand?: BuildDemandRow[];
    unitsPerFacility?: number;
  } | null;
}

function CompetitorRow({
  comp,
  color,
  dim = false,
}: {
  comp: Competitor;
  color: string;
  dim?: boolean;
}) {
  const linkable = comp.corporationSequentialId != null || comp.corporationId;
  return (
    <div className="flex items-center gap-2">
      <span
        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: color, opacity: dim ? 0.55 : 1 }}
      />
      {linkable ? (
        <Link
          href={`/corporation/${comp.corporationSequentialId ?? comp.corporationId}`}
          className={`truncate hover:underline ${dim ? "text-muted" : "text-primary"}`}
        >
          {comp.corporationName}
        </Link>
      ) : (
        <span className={`truncate ${dim ? "text-muted" : "text-foreground"}`}>
          {comp.corporationName}
        </span>
      )}
      <span
        className={`ml-auto tabular-nums font-medium ${dim ? "text-muted" : "text-foreground"}`}
      >
        {formatPercent(Number(comp.marketShare))}
      </span>
    </div>
  );
}

export default function MarketPositionPanel({
  market,
  sector,
  corporation,
  financials,
  supplies = [],
  compact = false,
  isOwner = true,
  room = null,
}: MarketPositionPanelProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const { formatAmount, formatAmountChip, toInternalFrom } = useCurrency();
  const pieSize = compact ? 152 : 128;
  const sites = facilityPlural(sector.sectorType);

  const [nppOpen, setNppOpen] = useState(false);

  const playerRivals = market.competitors.filter((c) => !c.isNpp);
  const nppRivals = market.competitors.filter((c) => c.isNpp);
  const nppShare = nppRivals.reduce((sum, c) => sum + c.marketShare, 0);
  const dominantRival = market.competitors.reduce<Competitor | null>((top, comp) => {
    if (!top || comp.marketShare > top.marketShare) return comp;
    return top;
  }, null);
  const showDominantRivalNote =
    dominantRival != null &&
    Number.isFinite(dominantRival.marketShare) &&
    dominantRival.marketShare >= 50;

  const sectorCurrency = COUNTRY_CURRENCY_MAP[(sector.countryId ?? "US") as CountryId] ?? "USD";
  const corpCurrency = (corporation.liquidCurrencyCode ?? sectorCurrency) as CurrencyCode;
  const marketCurrencyNote = `Total market combines every producer's sector revenue in this state and industry, per turn. Shares divide each producer's revenue by that total so they add up to 100%. Local mode shows ${sectorCurrency}; other display modes convert from the same value.`;
  const fmtMarketChip = (v: number) => formatAmountChip(v, sectorCurrency);
  const fmtCorpSectorMoney = (v: number) =>
    formatAmount(toInternalFrom(v, corpCurrency), corpCurrency);
  const perTurn = (v: number) => Math.round(v / 24);

  // Use realized revenue when available so displayed revenue reconciles with market share.
  const displayedSectorRevenueDaily =
    financials != null ? (financials.realizedRevenue ?? financials.revenue) : null;

  const buyersRoomUnits =
    room?.measuredDemandGapUnits != null ? Math.max(0, room.measuredDemandGapUnits) : null;
  const fmtUnits = (v: number) => Math.round(v).toLocaleString("en-US");
  const readoutText = useTranslations("corporations.sectorInvestment.marketReadout");
  const readout =
    room?.buildDemand?.length && room.unitsPerFacility
      ? buildMarketReadout(room.buildDemand, room.unitsPerFacility)
      : null;
  const roomValue =
    readout?.summary === "some-waiting"
      ? readoutText("sidebarSome", {
          products: readout.products
            .filter((p) => p.verdict === "waiting")
            .map((p) => COMMODITY_LABELS[p.commodity])
            .join(", "),
        })
      : readout?.summary === "none-waiting"
        ? readout.hasUnfilledOrders
          ? readoutText("sidebarUnfilled")
          : readout.products.some((p) => p.capHiddenUnmet != null)
            ? readoutText("sidebarCapped")
            : readoutText("sidebarNone")
        : null;

  const resolvedRoomText = roomValue
    ? roomValue
    : buyersRoomUnits === 0 && readout?.hasUnfilledOrders
      ? readoutText("sidebarUnfilled")
      : buyersRoomUnits == null
        ? t("estimateUnavailable")
        : t("estimatedBuildPlants", {
            plants: roomInPlantsLabel(buyersRoomUnits, sector),
          });
  const roomTitle =
    buyersRoomUnits != null
      ? t("buildRoomCapacity", {
          units: fmtUnits(buyersRoomUnits),
          unit: CAPACITY_UNIT_LABEL,
        })
      : undefined;

  const seenUnserved = new Set<string>();
  const unservedLines = (room?.buildDemand ?? []).flatMap((row) => {
    if (seenUnserved.has(row.commodity)) return [];
    const sale = supplies.find((x) => x.commodity === row.commodity);
    if (!sale?.settledSales) return [];
    const reason = unservedDemandReason({
      unmetUnits: row.unmet,
      offered: sale.settledSales.offered,
      soldOutside: sale.settledSales.sold,
      ownSites: sale.settledSales.ownSites,
      unsold: sale.unsold,
      unservedBy: sale.settledSales.unservedBy,
    });
    if (!reason) return [];
    seenUnserved.add(row.commodity);
    return [{ commodity: row.commodity, text: UNSERVED_DEMAND_TEXT[reason] }];
  });

  const exposure = market.attackExposure;
  const exposurePct = exposure ? Math.round(exposure.successProbability * 100) : null;
  const exposureTooltip = exposure
    ? `${exposure.rivalName}, the strongest marketer in this market, could attempt to take ${exposure.plantsAtRisk} of your ${exposure.plantCount} ${sites} (${exposurePct}% odds). Higher marketing strength lowers both odds and exposure.`
    : "";

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h2 className={`${compact ? "text-body-lg" : "text-heading"} font-bold text-foreground`}>
            {compact
              ? "Market position"
              : `Market position: ${sector.sectorLabel} in ${sector.stateName}`}
          </h2>
          <Tooltip content={marketCurrencyNote}>
            <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
              ?
            </span>
          </Tooltip>
        </div>
        <span className="text-body-sm font-semibold tabular-nums text-foreground">
          {fmtMarketChip(perTurn(market.totalMarket))}/turn
        </span>
      </div>

      <div className={`flex ${compact ? "flex-col" : "flex-col sm:flex-row"} items-center gap-4`}>
        <div className="shrink-0">
          <MarketPie
            myShare={market.marketShare}
            myColor={corporation.brandColor ?? "#3b82f6"}
            competitors={market.competitors}
            size={pieSize}
            isOwner={isOwner}
            ownerName={corporation.name}
          />
        </div>
        <div className="w-full flex-1 space-y-1.5 text-body-sm">
          {/* This corporation */}
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: corporation.brandColor ?? "#3b82f6" }}
            />
            <span className="truncate font-medium text-primary">{corporation.name}</span>
            <span className="ml-auto tabular-nums font-medium text-foreground">
              {formatPercent(Number(market.marketShare))}
            </span>
          </div>

          {/* Player rivals */}
          {playerRivals.map((comp, i) => (
            <CompetitorRow
              key={comp.corporationId ?? comp.corporationName}
              comp={comp}
              color={comp.brandColor || playerSlotColor(comp.corporationId, i)}
            />
          ))}

          {/* Collapsed NPP field */}
          {nppRivals.length > 0 && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setNppOpen((v) => !v)}
                aria-expanded={nppOpen}
                className="flex w-full items-center gap-2 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              >
                <span
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: NPP_ARC_COLOR, opacity: 0.55 }}
                />
                <span className="truncate text-muted">
                  NPP field
                  <span className="ml-1 text-body-sm text-muted">
                    ({nppRivals.length} corp{nppRivals.length === 1 ? "" : "s"})
                  </span>
                </span>
                <svg
                  className={`h-3 w-3 shrink-0 text-muted transition-transform ${nppOpen ? "rotate-90" : ""}`}
                  viewBox="0 0 12 12"
                  fill="currentColor"
                  aria-hidden
                >
                  <path d="M4 2l4 4-4 4z" />
                </svg>
                <span className="ml-auto tabular-nums font-medium text-foreground">
                  {formatPercent(nppShare)}
                </span>
              </button>

              {nppOpen && (
                <div className="space-y-1.5 border-l border-card-border/60 pl-3">
                  {nppRivals.map((comp) => (
                    <CompetitorRow
                      key={comp.corporationId ?? comp.corporationName}
                      comp={comp}
                      color={NPP_ARC_COLOR}
                      dim
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {showDominantRivalNote && dominantRival && (
        <p
          className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm leading-snug text-foreground"
          data-testid="market-dominant-rival-note"
        >
          <strong>Concentrated supply:</strong>{" "}
          {dominantRival.corporationSequentialId != null || dominantRival.corporationId ? (
            <Link
              href={`/corporation/${dominantRival.corporationSequentialId ?? dominantRival.corporationId}`}
              className="font-semibold text-primary hover:underline"
            >
              {dominantRival.corporationName}
            </Link>
          ) : (
            <span className="font-semibold">{dominantRival.corporationName}</span>
          )}{" "}
          holds {formatPercent(Number(dominantRival.marketShare))} of local supply. A single large
          producer can shift clearing prices and fill rates regardless of local demand.
        </p>
      )}

      {market.totalMarket <= 0 && (
        <p className="text-body-sm leading-snug text-muted" data-testid="market-zero-note">
          Total market measures producer revenue and rounds small amounts to zero.
          {room?.buildDemand?.some((row) => (row.unmet ?? 0) > 0) &&
            " Paid orders went unfilled. Check Operations -> Pricing posture to see your asking price."}
        </p>
      )}

      {/* Compact sidebar footer: Room to build + Takeover risk */}
      {compact && (room != null || exposure != null) && (
        <div className="space-y-2 border-t border-card-border pt-3 text-body-sm">
          {room != null && (
            <div className="flex items-center justify-between gap-2">
              <Tooltip content={t("demandEstimate")}>
                <span className="cursor-help border-b border-dashed border-card-border/70 text-muted">
                  {t("estimatedBuildRoom")}
                </span>
              </Tooltip>
              <span
                className={`text-right font-medium tabular-nums ${
                  (buyersRoomUnits ?? 0) > 0 || readout?.summary === "some-waiting"
                    ? "text-foreground"
                    : "text-muted"
                }`}
                title={roomTitle}
              >
                {resolvedRoomText}
              </span>
            </div>
          )}
          {exposure && exposurePct != null && (
            <div className="flex items-center justify-between gap-2">
              <Tooltip content={exposureTooltip}>
                <span className="cursor-help border-b border-dashed border-card-border/70 text-muted">
                  Takeover risk
                </span>
              </Tooltip>
              <span className="font-semibold tabular-nums text-foreground">
                {exposurePct}% · {fmtUnits(exposure.plantsAtRisk)} {sites}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Full mode (Market & supply tab): 3-tile summary strip */}
      {!compact && (
        <div className="grid grid-cols-1 gap-2.5 border-t border-card-border pt-4 sm:grid-cols-3">
          <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2 text-body-sm">
              <span className="text-muted">Your sector revenue</span>
              <span className="font-semibold tabular-nums text-primary">
                {formatPercent(Number(market.marketShare))} share
              </span>
            </div>
            <p
              className="text-body font-bold tabular-nums text-success"
              data-testid="sector-market-revenue"
            >
              {displayedSectorRevenueDaily != null
                ? `${fmtCorpSectorMoney(perTurn(displayedSectorRevenueDaily))}/turn`
                : "n/a"}
            </p>
            <p className="text-body-sm text-muted">
              {market.competitors.length} rivals ({playerRivals.length} players · {nppRivals.length}{" "}
              NPPs)
            </p>
          </div>

          <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 px-3.5 py-2.5">
            <div className="flex items-center gap-1 text-body-sm">
              <Tooltip content={t("demandEstimate")}>
                <span className="cursor-help border-b border-dashed border-card-border/70 text-muted">
                  {t("estimatedBuildRoom")}
                </span>
              </Tooltip>
            </div>
            <p
              className={`text-body font-bold tabular-nums ${
                (buyersRoomUnits ?? 0) > 0 || readout?.summary === "some-waiting"
                  ? "text-foreground"
                  : "text-muted"
              }`}
              title={roomTitle}
            >
              {room != null ? resolvedRoomText : "n/a"}
            </p>
            <p className="text-body-sm text-muted">
              {(buyersRoomUnits ?? 0) > 0 || readout?.summary === "some-waiting"
                ? "Unmet buyer demand available"
                : "Current output covers paid orders"}
            </p>
          </div>

          {exposure && exposurePct != null ? (
            <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 px-3.5 py-2.5">
              <div className="flex items-center gap-1 text-body-sm">
                <Tooltip content={exposureTooltip}>
                  <span className="cursor-help border-b border-dashed border-card-border/70 text-muted">
                    Takeover risk
                  </span>
                </Tooltip>
              </div>
              <p className="text-body font-bold tabular-nums text-warning">
                {exposurePct}% · {fmtUnits(exposure.plantsAtRisk)} {sites}
              </p>
              <p className="truncate text-body-sm text-muted">Top rival: {exposure.rivalName}</p>
            </div>
          ) : (
            <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 px-3.5 py-2.5">
              <span className="block text-body-sm text-muted">Competitors</span>
              <p className="text-body font-bold tabular-nums text-foreground">
                {market.competitors.length}
              </p>
              <p className="text-body-sm text-muted">
                {playerRivals.length} players · {nppRivals.length} NPPs
              </p>
            </div>
          )}
        </div>
      )}

      {unservedLines.length > 0 && (
        <ul className="space-y-1 border-t border-card-border/60 pt-2 text-body-sm leading-snug text-muted">
          {unservedLines.map((line) => (
            <li key={line.commodity}>
              <span className="font-medium text-foreground">
                {COMMODITY_LABELS[line.commodity]}:
              </span>{" "}
              {line.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
