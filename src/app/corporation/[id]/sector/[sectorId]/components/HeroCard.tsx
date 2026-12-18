"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import Image from "next/image";
import Link from "next/link";
import { STATE_FLAGS } from "@/lib/constants/flags";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporationsClient";
import { useCurrency } from "@/contexts/CurrencyContext";
import { getTypeColor } from "../lib/helpers";
import { settledSectorRevenuePerTurn } from "../settledRevenue";
import type {
  SectorData,
  CorporationRef,
  CeoRef,
  Financials,
  Margins,
  Market,
  FinancialVisibility,
} from "../types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { financialVisibilityCopy } from "../lib/financialVisibility";
import { InfoTooltip } from "@/components/InfoTooltip";
import { Building2, MapPin, UserRound, EyeOff } from "lucide-react";

interface HeroCardProps {
  sector: SectorData;
  corporation: CorporationRef;
  ceo: CeoRef | null;
  financials: Financials | null;
  margins: Margins | null;
  financialVisibility?: FinancialVisibility;
  market: Market;
  corpHref: string;
  stateHref: string;
}

export default function HeroCard({
  sector,
  corporation,
  ceo,
  financials,
  margins,
  financialVisibility,
  market,
  corpHref,
  stateHref,
}: HeroCardProps) {
  // When a money stat is absent because it was withheld (not zero), render
  // a labelled "Hidden" marker with the reason instead of a bare dash that
  // reads as a real $0. Otherwise fall through to the ordinary dash.
  const hiddenCopy =
    financialVisibility?.hidden === true
      ? financialVisibilityCopy(financialVisibility.reason)
      : null;
  const hiddenMarker = hiddenCopy ? (
    <InfoTooltip
      width={260}
      trigger={
        <span className="inline-flex cursor-help items-center gap-1 border-b border-dotted border-muted/40 text-body-sm font-semibold text-muted">
          <EyeOff className="h-3 w-3" aria-hidden />
          {hiddenCopy.short}
        </span>
      }
    >
      <p className="mb-1 font-semibold text-foreground">{hiddenCopy.title}</p>
      <p className="text-muted">{hiddenCopy.body}</p>
    </InfoTooltip>
  ) : (
    "n/a"
  );
  const { formatAmount, toInternalFrom } = useCurrency();
  const liquidCode = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const fmtMoney = (value: number) =>
    formatAmount(liquidCode ? toInternalFrom(value, liquidCode) : value, liquidCode);
  // ₳-anchored amounts (e.g. for-sale price) skip the local→anchor pre-conversion.
  // Pass undefined as nativeCurrencyCode so the user's wallet preference governs.
  const fmtAnchor = (value: number) => formatAmount(value);
  return (
    <div className="mb-5 overflow-hidden rounded-2xl border border-card-border bg-card shadow-card sm:mb-6">
      {/* Flag + title + metadata */}
      <div className="flex items-center gap-3 px-4 py-3.5 sm:px-5 sm:py-4">
        {STATE_FLAGS[sector.stateId] && (
          <Image
            src={STATE_FLAGS[sector.stateId]}
            alt={displayCanadianRegionCode(sector.stateId)}
            width={44}
            height={30}
            className="shrink-0 rounded-md object-cover"
            unoptimized={bypassNextImageOptimization(STATE_FLAGS[sector.stateId])}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-heading font-bold tracking-tight text-foreground">
              {sector.displayName ?? sector.sectorLabel}
            </h1>
            {sector.displayName && (
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-body-sm font-medium ${getTypeColor(sector.sectorType)}`}
              >
                {OPERATING_SECTOR_TYPE_LABELS[sector.sectorType]}
              </span>
            )}
            {sector.forSale && (
              <span
                className="inline-flex items-center rounded-full border border-success/40 bg-success/10 px-2 py-0.5 text-body-sm font-bold uppercase tracking-wider text-success"
                title={`Asking price: ${fmtAnchor(sector.forSale.priceAnchor)}`}
              >
                {sector.forSale.foreclosed ? "Foreclosure sale" : "For sale"} ·{" "}
                {fmtAnchor(sector.forSale.priceAnchor)}
              </span>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-body-sm">
            <Link
              href={stateHref}
              className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-elevated px-2.5 py-1 text-muted transition-colors hover:border-primary/40 hover:text-foreground"
            >
              <MapPin className="h-3 w-3 text-primary" />
              {sector.stateName}
            </Link>
            <Link
              href={corpHref}
              className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-elevated px-2.5 py-1 text-muted transition-colors hover:border-primary/40 hover:text-foreground"
            >
              <Building2 className="h-3 w-3 text-primary" />
              {corporation.name}
            </Link>
            {ceo && (
              <Link
                href={`/character/${ceo.sequentialId}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-elevated px-2.5 py-1 text-muted transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <UserRound className="h-3 w-3 text-primary" />
                {ceo.name}
              </Link>
            )}
          </div>
        </div>
        <CorporationLogo
          logoUrl={corporation.logoUrl}
          name={corporation.name}
          size="h-12 w-12"
          className="rounded-lg border border-card-border bg-card-elevated"
        />
      </div>

      {/* Stats strip, scrollable on mobile */}
      {/* Phones: a two-column grid so every figure is readable without sideways
          scrolling; wider screens keep the single scrolling row. */}
      <div className="grid grid-cols-2 gap-px border-t border-card-border bg-card-border sm:flex sm:gap-0 sm:divide-x sm:divide-card-border sm:overflow-x-auto sm:bg-transparent">
        <div className="min-w-0 bg-card px-3 py-2.5 odd:last:col-span-2 sm:min-w-[90px] sm:shrink-0 sm:px-4 sm:py-3">
          <span className="block text-body-sm font-medium text-muted">Actual revenue</span>
          <span className="text-body font-bold tabular-nums text-success">
            {financials ? (
              <>
                {fmtMoney(settledSectorRevenuePerTurn(financials))}
                <span className="text-body-sm font-normal text-muted">/turn</span>
              </>
            ) : (
              hiddenMarker
            )}
          </span>
        </div>
        <div className="min-w-0 bg-card px-3 py-2.5 odd:last:col-span-2 sm:min-w-[90px] sm:shrink-0 sm:px-4 sm:py-3">
          <span className="block text-body-sm font-medium text-muted">Net profit</span>
          <span
            className={`text-body font-bold tabular-nums ${financials ? ((financials.siteStatement?.profit ?? financials.profit) >= 0 ? "text-success" : "text-error") : ""}`}
          >
            {financials ? (
              <>
                {fmtMoney(Math.round((financials.siteStatement?.profit ?? financials.profit) / 24))}
                <span className="text-body-sm font-normal text-muted">/turn</span>
              </>
            ) : (
              hiddenMarker
            )}
          </span>
        </div>
        <div className="min-w-0 bg-card px-3 py-2.5 odd:last:col-span-2 sm:min-w-[90px] sm:shrink-0 sm:px-4 sm:py-3">
          <span className="block text-body-sm font-medium text-muted">
            {financials?.siteStatement ? "Pre-tax margin, this sector" : "Eff. Margin"}
          </span>
          <span className="text-body font-bold tabular-nums text-foreground">
            {/* Rounded for display: the margin is a computed float, and the raw
                value renders as "37.40833333333334%" in this narrow stat cell. */}
            {financials?.siteStatement
              ? financials.siteStatement.netMarginPct == null
                ? "n/a"
                : `${financials.siteStatement.netMarginPct.toFixed(1)}%`
              : margins
                ? `${margins.effective.toFixed(1)}%`
                : hiddenMarker}
          </span>
        </div>
        <div className="min-w-0 bg-card px-3 py-2.5 odd:last:col-span-2 sm:min-w-[90px] sm:shrink-0 sm:px-4 sm:py-3">
          <span className="block text-body-sm font-medium text-muted">Market share</span>
          <span className="text-body font-bold tabular-nums text-primary">
            {Number.isInteger(market.marketShare)
              ? market.marketShare
              : market.marketShare.toFixed(1)}
            %
          </span>
        </div>
        <div className="min-w-0 bg-card px-3 py-2.5 odd:last:col-span-2 sm:min-w-[90px] sm:shrink-0 sm:px-4 sm:py-3">
          <span className="block text-body-sm font-medium text-muted">Workers</span>
          <span className="text-body font-bold tabular-nums text-foreground">
            {sector.workers != null ? sector.workers.toLocaleString("en-US") : hiddenMarker}
          </span>
        </div>
      </div>
    </div>
  );
}
