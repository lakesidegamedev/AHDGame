"use client";

import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import { ownSiteLabel } from "@/lib/corporations/ownSiteDeliveries";
import ShortageBadge from "../components/ShortageBadge";
import { THROUGHPUT_MIN } from "@/lib/market/throughput";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  getCommodityDisplayCurrency,
  convertCommodityPrice,
} from "@/lib/commodity-map/commodityPriceDisplay";
import { formatCompactAmount, formatPercent, formatScore } from "@/lib/ui/numbers";
import type { CommoditiesData, CommodityFlow, ExtractionCapacityRow } from "../types";

interface CommoditiesPanelProps {
  commodities: CommoditiesData;
  countryId: CountryId;
  /** Extraction only — per-resource state capacity, so supply rows can show
   *  "your output vs what is left" without sending the player to another tab. */
  capacityRows?: ExtractionCapacityRow[] | null;
  forexEnabled: boolean;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
}

/** Compact unit formatter shared by the row header and the capacity strip. */
function fmtUnits(value: number | null | undefined): string {
  const safe = value ?? 0;
  const v = Math.abs(safe);
  if (v >= 1000) return formatCompactAmount(safe);
  if (v >= 10) return Math.round(safe).toString();
  return formatScore(safe, 1);
}

function formatPrice(value: number | null): string {
  if (value == null) return "Unavailable";
  return formatScore(value, 2);
}

function getPriceToneClass(
  value: number | null,
  basePrice: number | null,
  isDemand: boolean
): string {
  if (value == null || basePrice == null) return "text-muted";
  if (value === basePrice) return "text-muted";
  const isHigh = value > basePrice;
  if (isDemand) {
    return isHigh ? "text-error" : "text-success";
  }
  return isHigh ? "text-success" : "text-error";
}

function CommodityItem({
  flow,
  isDemand,
  countryId,
  capacityRow,
  forexEnabled,
  exchangeRates,
}: {
  flow: CommodityFlow;
  isDemand: boolean;
  countryId: CountryId;
  /** State capacity for this resource, when it is an extractable. */
  capacityRow?: ExtractionCapacityRow | null;
  forexEnabled: boolean;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
}) {
  const currencyCode = getCommodityDisplayCurrency(countryId);
  const displayGlobal = convertCommodityPrice(
    flow.globalPrice,
    currencyCode,
    forexEnabled,
    exchangeRates
  );
  const displayNational = convertCommodityPrice(
    flow.nationalPrice,
    currencyCode,
    forexEnabled,
    exchangeRates
  );
  const displayRegional = convertCommodityPrice(
    flow.regionalPrice,
    currencyCode,
    forexEnabled,
    exchangeRates
  );
  const displayBase = convertCommodityPrice(
    flow.basePrice,
    currencyCode,
    forexEnabled,
    exchangeRates
  );

  return (
    <div className="min-w-0 rounded-lg border border-card-border bg-card-elevated/40 p-3">
      <div className="flex min-w-0 items-center gap-2 text-body">
        <Link
          href={`/commodity/${flow.commodity}`}
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded border text-body-sm font-bold ${flow.colors} transition-opacity hover:opacity-80`}
        >
          {flow.icon}
        </Link>
        <Link
          href={`/commodity/${flow.commodity}`}
          className="min-w-0 flex-1 truncate font-medium text-foreground transition-colors hover:text-primary"
        >
          {flow.label}
          {isDemand && flow.shortageRatio != null && flow.shortageRatio > 1 && (
            <ShortageBadge ratio={flow.shortageRatio} />
          )}
        </Link>
        <span
          className={`shrink-0 whitespace-nowrap font-medium tabular-nums text-body-sm ${isDemand ? "text-error" : "text-success"}`}
        >
          {fmtUnits(flow.units)} {flow.unit}
        </span>
      </div>
      <div className="mt-1.5 space-y-1 pl-8">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-body-sm">
          <span className="text-muted tabular-nums">{formatPercent(flow.weight)} weight</span>
          <span
            className={`tabular-nums ${getPriceToneClass(displayGlobal, displayBase, isDemand)}`}
            title="Global price"
          >
            G {formatPrice(displayGlobal)}
          </span>
          <span
            className={`tabular-nums ${getPriceToneClass(displayNational, displayBase, isDemand)}`}
            title="National price"
          >
            N {formatPrice(displayNational)}
          </span>
          <span
            className={`tabular-nums ${getPriceToneClass(displayRegional, displayBase, isDemand)}`}
            title="Regional price"
          >
            R {formatPrice(displayRegional)}
          </span>
        </div>
        {flow.priceImpact !== 0 && (
          <div>
            <InfoTooltip
              trigger={
                <span
                  className={`text-body-sm font-medium tabular-nums ${
                    flow.priceImpact > 0 ? "text-success" : "text-error"
                  }`}
                >
                  {flow.priceImpact > 0 ? "+" : ""}
                  {formatPercent(flow.priceImpact, 1)} margin
                </span>
              }
            >
              {isDemand
                ? "How this input's current market price moves your sector's profit margin vs. baseline. Positive means it's cheaper than normal right now (helps your margin); negative means it's pricier (squeezes it)."
                : "How this output's current market price moves your sector's profit margin vs. baseline. Positive means it's selling above its normal price (helps your margin); negative means it's selling below (squeezes it)."}
            </InfoTooltip>
          </div>
        )}
        {flow.priceImpact === 0 && <span className="text-body-sm text-muted">balanced</span>}
        {isDemand && flow.inputAvailability != null && flow.inputAvailability < 0.98 && (
          <div
            className={`text-body-sm font-medium tabular-nums ${
              flow.inputAvailability < 0.6 ? "text-error" : "text-warning"
            }`}
            title={`The world market only supplies ${Math.round(flow.inputAvailability * 100)}% of the demand for this input. That is a global shortage, not something about your state or region. Whichever input is hardest to get caps what you can make, so lock in supply or switch inputs.`}
          >
            {Math.round(flow.inputAvailability * 100)}% available globally (input-limited)
          </div>
        )}
        {!isDemand && flow.soldFraction != null && (
          <div>
            <InfoTooltip
              trigger={
                <span
                  className={`text-body-sm font-medium tabular-nums ${
                    flow.soldFraction + (flow.ownSite?.share ?? 0) >= 0.995
                      ? "text-success"
                      : flow.soldFraction + (flow.ownSite?.share ?? 0) >= 0.7
                        ? "text-warning"
                        : "text-error"
                  }`}
                >
                  {Math.round(flow.soldFraction * 100)}% of this output’s offers sold
                  {flow.soldFractionBasis === "estimate" ? " (market estimate)" : ""}
                  {ownSiteLabel(flow.ownSite?.share)
                    ? `, ${ownSiteLabel(flow.ownSite?.share)}`
                    : ""}
                </span>
              }
            >
              Share of this commodity’s offers that sold last turn. The Pricing panel shows one
              blended figure across every output this sector makes, so a sector that sells one
              commodity out completely and another barely at all still reads as a middling number
              there. Use this row to see which output is the one not selling.
              {flow.soldFractionBasis === "estimate"
                ? " This plant has no settled sales record yet, so this is the market's estimate, not a count of units buyers paid for."
                : ""}
            </InfoTooltip>
          </div>
        )}
        {!isDemand &&
          flow.realizationFactor != null &&
          flow.realizationPriceOverBase != null &&
          Math.abs(flow.realizationFactor - 1) >= 0.005 && (
            <div
              className={`text-body-sm font-medium tabular-nums ${
                flow.realizationFactor > 1 ? "text-success" : "text-error"
              }`}
              title={`Market price is ${formatScore(flow.realizationPriceOverBase, 2)}× the normal price as of last turn, so what you earn here is multiplied by ${flow.realizationFactor}. Shortages pay more, gluts pay less.`}
            >
              Realizes ×{formatScore(flow.realizationFactor, 2)} @{" "}
              {formatScore(flow.realizationPriceOverBase, 2)}× base
            </div>
          )}
        {/* "How much am I pulling vs how much is left?" — the two halves of that
            question used to live on different tabs: your output here on Market,
            state capacity over on Operations in ResourceCapacityPanel. Player
            report, #gameplay-advisors 2026-07-29. Put both on the row. */}
        {!isDemand && capacityRow && (
          <div className="rounded border border-card-border/60 bg-card-elevated/40 px-2 py-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm tabular-nums">
              <span className="text-muted">
                you <span className="font-semibold text-foreground">{fmtUnits(flow.units)}</span>
              </span>
              <span className="text-muted/50">·</span>
              <span className="text-muted">
                state capacity{" "}
                <span className="font-semibold text-foreground">
                  {fmtUnits(capacityRow.capacity)}
                </span>
              </span>
              <span className="text-muted/50">·</span>
              <span
                className={
                  capacityRow.headroom > 0
                    ? "text-success"
                    : capacityRow.headroom < 0
                      ? "text-error"
                      : "text-muted"
                }
                title={
                  capacityRow.headroom >= 0
                    ? "Unclaimed capacity left in this state, across every extraction sector operating here. Room to grow into."
                    : "Sectors here are trying to pull out more than this state's deposits can give. Every sector, including yours, gets cut back to fit."
                }
              >
                {capacityRow.headroom >= 0
                  ? `${fmtUnits(capacityRow.headroom)} headroom`
                  : `${fmtUnits(Math.abs(capacityRow.headroom))} over the limit`}
              </span>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-card-border">
              <div
                className={`h-full rounded-full ${
                  capacityRow.headroom < 0 ? "bg-error" : "bg-success"
                }`}
                style={{
                  width: `${Math.min(100, capacityRow.capacity > 0 ? (capacityRow.desired / capacityRow.capacity) * 100 : 0)}%`,
                }}
                title={`All extraction sectors in this state want ${fmtUnits(capacityRow.desired)} of ${fmtUnits(capacityRow.capacity)} capacity`}
              />
            </div>
          </div>
        )}
        {!isDemand && flow.capacityMultiplier != null && flow.capacityMultiplier < 1 && (
          <div>
            <InfoTooltip
              trigger={
                <span
                  className={`text-body-sm font-medium tabular-nums ${
                    flow.capacityMultiplier <= 0
                      ? "text-muted"
                      : flow.capacityMultiplier < 0.5
                        ? "text-error"
                        : "text-warning"
                  }`}
                >
                  {flow.capacityMultiplier <= 0
                    ? "No deposits in this state (0% capacity)"
                    : `Capacity utilization: ${Math.round(flow.capacityMultiplier * 100)}% (revenue-limited)`}
                </span>
              }
            >
              Extraction capacity is a per-state ceiling on how much of this raw resource you can
              pull to market. Revenue-limited means you have the output but only the share that fits
              under capacity earns revenue; the rest is stranded. Raise it by acquiring capacity,
              focusing your extraction, or expanding into states with headroom.
            </InfoTooltip>
          </div>
        )}
      </div>
    </div>
  );
}

export default function CommoditiesPanel({
  commodities,
  countryId,
  capacityRows,
  forexEnabled,
  exchangeRates,
}: CommoditiesPanelProps) {
  const capacityByResource = new Map((capacityRows ?? []).map((r) => [r.resource, r]));
  if (commodities.supplies.length === 0 && commodities.demands.length === 0) {
    return null;
  }

  return (
    <div className="rounded-xl border border-card-border bg-card p-6">
      <h2 className="text-heading font-bold text-foreground mb-1">Commodity flows</h2>
      <p className="text-body-sm text-muted mb-2">
        What this sector produces and consumes daily, with per-commodity impact on margins.
      </p>
      <p className="text-body-sm text-muted mb-4">
        G = global price, N = national price, R = regional price. Numbers are shown in the sector
        currency.
      </p>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {commodities.supplies.length > 0 && (
          <div className="min-w-0">
            <div className="mb-2 text-body-sm font-medium text-muted">
              Supplies (output revenue)
            </div>
            <div className="space-y-2.5">
              {commodities.supplies.map((s) => (
                <CommodityItem
                  key={s.commodity}
                  flow={s}
                  isDemand={false}
                  countryId={countryId}
                  capacityRow={capacityByResource.get(s.commodity) ?? null}
                  forexEnabled={forexEnabled}
                  exchangeRates={exchangeRates}
                />
              ))}
            </div>
          </div>
        )}
        {commodities.demands.length > 0 && (
          <div className="min-w-0">
            <div className="mb-2 text-body-sm font-medium text-muted">Demands (input costs)</div>
            <div className="space-y-2.5">
              {commodities.demands.map((d) => (
                <CommodityItem
                  key={d.commodity}
                  flow={d}
                  isDemand={true}
                  countryId={countryId}
                  forexEnabled={forexEnabled}
                  exchangeRates={exchangeRates}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {commodities.throughput && (
        <div className="mt-4 pt-3 border-t border-card-border flex items-center justify-between text-body">
          <InfoTooltip
            trigger={
              <span className="text-muted border-b border-dotted border-muted/40 cursor-default">
                Input throughput
              </span>
            }
            width={300}
          >
            <p className="text-muted text-body-sm">
              The value at right is a projection from the latest world-market balances. The throttle
              applied last turn can differ when regional deliveries or internal supply improve what
              reaches your plant. The throttle phases in over 5 game years and never cuts you below{" "}
              {Math.round((commodities.throughput.floor ?? THROUGHPUT_MIN) * 100)}%.
              {commodities.throughput.bindingInput && (
                <>
                  {" "}
                  {commodities.throughput.applied != null
                    ? "Last turn's binding input: "
                    : "Projected binding input: "}
                  <span className="font-medium text-foreground">
                    {commodities.throughput.bindingInput.replace(/_/g, " ")}
                  </span>
                  .
                </>
              )}
              {commodities.throughput.applied != null && (
                <>
                  {" "}
                  Last turn&apos;s applied throttle:{" "}
                  <span className="font-medium text-foreground tabular-nums">
                    ×{formatScore(commodities.throughput.applied, 2)}
                  </span>
                  .
                </>
              )}
            </p>
          </InfoTooltip>
          <span
            className={`font-bold tabular-nums ${
              commodities.throughput.projected >= 0.98
                ? "text-muted"
                : commodities.throughput.projected >= 0.8
                  ? "text-warning"
                  : "text-error"
            }`}
          >
            ×{formatScore(commodities.throughput.projected, 2)}
          </span>
        </div>
      )}

      {commodities.priceRealization && (
        <div className="mt-4 pt-3 border-t border-card-border flex items-center justify-between text-body">
          <InfoTooltip
            trigger={
              <span className="text-muted border-b border-dotted border-muted/40 cursor-default">
                Price realization
              </span>
            }
            width={300}
          >
            <p className="text-muted text-body-sm">
              Your realized revenue is scaled by the market price of what you sell, using last
              turn&apos;s prices weighted by your output mix. Selling into a shortage pays a premium
              (up to +100%); selling into a glut discounts your revenue (down to −30%). Expand where
              prices are above normal, but the bonus shrinks as the shortage closes.
              {commodities.priceRealization.applied != null && (
                <>
                  {" "}
                  Last turn this sector realized{" "}
                  <span className="font-medium text-foreground tabular-nums">
                    ×{formatScore(commodities.priceRealization.applied, 2)}
                  </span>
                  .
                </>
              )}
            </p>
          </InfoTooltip>
          <span
            className={`font-bold tabular-nums ${
              Math.abs(commodities.priceRealization.projected - 1) < 0.005
                ? "text-muted"
                : commodities.priceRealization.projected > 1
                  ? "text-success"
                  : "text-error"
            }`}
          >
            ×{formatScore(commodities.priceRealization.projected, 2)}
          </span>
        </div>
      )}

      <div className="mt-4 pt-3 border-t border-card-border flex items-center justify-between text-body">
        <InfoTooltip
          trigger={
            <span className="text-muted border-b border-dotted border-muted/40 cursor-default">
              Net commodity modifier
            </span>
          }
          width={280}
        >
          <p className="text-muted text-body-sm">
            Sum of input and output commodity effects, blended across global, national, and regional
            supply and demand. Raw D/S above 3x continues to worsen, but margin pressure uses a
            softened effective ratio.
            {commodities.commoditySupplyDemandBlendPct ? (
              <>
                {" "}
                Current blend (global / national / regional):{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {commodities.commoditySupplyDemandBlendPct.global}/
                  {commodities.commoditySupplyDemandBlendPct.national}/
                  {commodities.commoditySupplyDemandBlendPct.local}
                </span>
                .
              </>
            ) : null}
          </p>
        </InfoTooltip>
        <span
          className={`font-bold tabular-nums ${
            commodities.commodityMarginModifier === 0
              ? "text-muted"
              : commodities.commodityMarginModifier > 0
                ? "text-success"
                : "text-error"
          }`}
        >
          {commodities.commodityMarginModifier > 0 ? "+" : ""}
          {commodities.commodityMarginModifier}%
        </span>
      </div>
    </div>
  );
}
