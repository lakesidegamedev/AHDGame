"use client";

import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import { ArrowDownToLine, ArrowUpFromLine, Pickaxe } from "lucide-react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { THROUGHPUT_MIN } from "@/lib/market/throughput";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CURRENCY_SYMBOLS } from "@/lib/constants/currencyCodes";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  getCommodityDisplayCurrency,
  convertCommodityPrice,
} from "@/lib/commodity-map/commodityPriceDisplay";
import ShortageBadge from "../components/ShortageBadge";
import InputOffersHint from "../components/InputOffersHint";
import { costliestInput } from "../lib/costliestInput";
import { perProductSalePrices } from "../lib/perProductSalePrice";
import DetailsDisclosure from "../components/DetailsDisclosure";
import UnsoldNote from "../components/UnsoldNote";
import type { CommoditiesData, CommodityFlow, ExtractionCapacityRow, PlantsData } from "../types";
import { fmtUnits, fmtPct } from "../lib/plants";
import { inputBoughtScale } from "@/lib/corporations/rules/inputBoughtUnits";
import { inputBlockerText, inputSourceSplit } from "@/lib/corporations/rules/inputShortageReading";
import { ownSiteLabel } from "@/lib/corporations/ownSiteDeliveries";

interface InputsOutputsPanelProps {
  commodities: CommoditiesData;
  plants: PlantsData;
  countryId: CountryId;
  /** Extraction only — what is left in the ground in this region. */
  capacityRows?: ExtractionCapacityRow[] | null;
  isExtraction: boolean;
  forexEnabled: boolean;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
  stateId?: string;
  stateName?: string;
  isCeo?: boolean;
}

function fmtPrice(v: number | null): string {
  if (v == null) return "Unavailable";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
    Math.round(v * 100) / 100
  );
}

function signedPrice(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return `${rounded >= 0 ? "+" : ""}${rounded.toLocaleString("en-US", {
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Inputs and outputs, side by side.
 *
 * The old page split these across two panels in two tabs: what the sector BUYS
 * lived in one place and what it SELLS in another, so the single most useful
 * comparison in the whole economy — the price of what you buy against the price
 * of what you sell — was never on screen at once. Under plants that gap is
 * worse, because the input bill is now a real bill. This puts them adjacent.
 */
export default function InputsOutputsPanel({
  commodities,
  plants,
  countryId,
  capacityRows,
  isExtraction,
  forexEnabled,
  exchangeRates,
  stateId,
  stateName,
  isCeo = false,
}: InputsOutputsPanelProps) {
  const costliest = costliestInput(commodities.demands);
  const currencyCode = getCommodityDisplayCurrency(countryId);
  const price = (v: number) =>
    fmtPrice(convertCommodityPrice(v, currencyCode, forexEnabled, exchangeRates));
  const symbol = CURRENCY_SYMBOLS[currencyCode];
  const flowPrice = (v: number) => {
    if (convertCommodityPrice(v, currencyCode, forexEnabled, exchangeRates) == null)
      return "Price unavailable";
    return `${symbol}${currencySymbolSep(symbol)}${price(v)}`;
  };

  // Per-output clear rate, NOT the sector-wide blend. `plants.fillRate` is
  // soldUnits/producedUnits summed across the whole mix, so painting it on every
  // output row told a gas-and-oil extractor the same number twice and hid which
  // commodity was actually the one sitting unsold. Fall back to the blend only
  // when the per-commodity figure has not been persisted yet.
  const soldShareFor = (f: CommodityFlow) =>
    f.soldFraction ?? (f.settledSales ? null : plants.fillRate);
  const hasPerOutput = commodities.supplies.some((f) => f.soldFraction != null);
  // What the engine actually applied, floored at THROUGHPUT_MIN, the raw
  // availability ratio on the rows above is uncapped and is not the throttle.
  const throttleApplied = commodities.throughput?.applied ?? null;
  const throttleFloor = commodities.throughput?.floor ?? THROUGHPUT_MIN;
  // The callout under the input rows has to explain the run meter's "waiting on
  // inputs" slice, which is the settlement's input shortfall, not the
  // availability throttle quoted above (ticket 1754). These can diverge sharply:
  // a turn where availability was barely trimmed can still have lost most of its
  // run because the plant could not buy enough of the input. Read the slice off
  // the same idle causes the meter draws.
  const inputIdleShare =
    plants.capacityUnits != null && plants.capacityUnits > 0
      ? Math.min(
          1,
          Math.max(
            0,
            (plants.idleCauses?.find((c) => c.cause === "inputs")?.units ?? 0) /
              plants.capacityUnits
          )
        )
      : null;
  const showsInputShortfall =
    commodities.throughput?.bindingInput != null &&
    ((inputIdleShare ?? 0) > 0.005 || (throttleApplied != null && throttleApplied < 0.999));
  // The input rows that fell short, so each one can be marked and linked to its
  // sellers. A row is short when the world market could not cover its demand
  // or when the engine named it the binding input for the shortfall below.
  // Without this the run report said "the Inputs list names the missing input"
  // while no row was marked unless the callout's own thresholds passed.
  const bindingCommodity = commodities.throughput?.bindingInput ?? null;
  // A settled receipt is this plant's own record, so it decides the flag when
  // it has a row for the input. Without one, fall back to the world market and
  // the binding input.
  const shortInputs = new Set(
    commodities.demands
      .filter((f) =>
        f.inputReceipt
          ? f.inputReceipt.missingPerDay > 0
          : (f.inputAvailability != null && f.inputAvailability < 0.999) ||
            (showsInputShortfall && f.commodity === bindingCommodity)
      )
      .map((f) => f.commodity)
  );
  // The settlement can lose units to inputs while no row is short on the world
  // market (the shortfall is what this plant could buy locally). Say so rather
  // than leave the list silent.
  const unmarkedInputStop = shortInputs.size === 0 && (inputIdleShare ?? 0) > 0.005;
  const inputBillSharePct =
    plants.pnl && plants.pnl.revenueAnchor > 0
      ? (plants.pnl.inputsAnchor / plants.pnl.revenueAnchor) * 100
      : null;
  // The flow rows arrive at nameplate: what a plant running flat out would buy
  // and make. The bill and the sales ran at the plant's real output, and the
  // output price was the market's, not what the sales realized, so a player
  // multiplying units by price on this panel landed on different totals from
  // the money panel (ticket 1448). Show last turn as it happened: inputs scaled
  // so units x billed price sums to the booked input bill, outputs at the units
  // actually made and, for a one-product plant, the average price realized.
  const inputUnitScale = inputBoughtScale(
    plants.pnl?.inputsAnchor,
    commodities.demands.map((d) => ({ units: d.units, price: d.billedUnitPrice ?? d.marketPrice }))
  );
  const nameplateOutputUnits = commodities.supplies.reduce(
    (sum, f) => sum + Math.max(0, f.units),
    0
  );
  const outputUnitScale =
    !isExtraction && plants.producedUnits != null && nameplateOutputUnits > 0
      ? plants.producedUnits / nameplateOutputUnits
      : 1;
  const realizedOutputPrice =
    commodities.supplies.length === 1 ? (plants.pnl?.avgSalePriceAnchor ?? null) : null;
  // Multi-output sector: split the blended average by each output's recorded
  // revenue share, so ordnance and chemicals each show what they sold for
  // instead of one price that fits neither. Empty until a turn records the
  // split; rows then keep the market price.
  const perProductPrice = perProductSalePrices({
    supplies: commodities.supplies.map((f) => ({
      commodity: f.commodity,
      units: f.units,
      soldFraction: f.soldFraction,
      revenueShare: f.revenueShare,
      settledUnitPrice: f.settledUnitPrice,
    })),
    revenue: plants.pnl?.revenueAnchor,
    soldUnits: plants.soldUnits,
    fallbackSoldFraction: plants.fillRate,
    settled: plants.truth?.salesBasis === "settlement",
  });
  const hasSettledSales = commodities.supplies.some((flow) => flow.settledSales?.sold);
  const showsRealizedOutput =
    hasSettledSales || realizedOutputPrice != null || perProductPrice.size > 0;

  return (
    <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
      <h2 className="text-heading font-bold text-foreground">What goes in, what comes out</h2>
      <p className="mb-4 mt-1 text-body-sm text-muted">
        Your plants buy the things on the left and make the things on the right. Amounts are daily.
        Prices are per unit, in {currencyCode}: what you were charged for inputs
        {showsRealizedOutput
          ? hasSettledSales || perProductPrice.size > 0
            ? " and what each thing you make sold for"
            : " and what your sales averaged"
          : ""}
        .{" "}
        {hasPerOutput && "Each thing you make sells at its own rate, the rows are not one number."}
      </p>

      {isCeo && (
        <section
          aria-label="Last settled sales"
          className="mb-5 rounded-lg border border-card-border bg-card-muted p-4"
        >
          <h3 className="font-semibold text-foreground">Last settled sales</h3>
          <p className="text-body-sm text-muted">
            External sales as a share of all units offered, including stock carried forward. Amounts
            are per turn.
          </p>
          {commodities.supplies.length === 0 ? (
            <p className="text-body-sm text-muted">No tracked outputs.</p>
          ) : (
            commodities.supplies.map((flow) => {
              const sale = flow.settledSales;
              return (
                <div key={flow.commodity} className="mt-3 text-body-sm">
                  <p className="font-semibold text-foreground">
                    {flow.label}:{" "}
                    {sale && sale.offered > 0
                      ? `${fmtPct(sale.sold / sale.offered)} of offers sold externally`
                      : "Sales share unavailable"}
                  </p>
                  {sale ? (
                    <p className="text-muted">
                      {fmtUnits(sale.produced)} {flow.unit} made · {fmtUnits(sale.offered)}{" "}
                      {flow.unit} offered · {fmtUnits(sale.sold)} {flow.unit} sold externally ·{" "}
                      {fmtUnits(sale.ownSites)} {flow.unit} sent to own sites
                    </p>
                  ) : (
                    <p className="text-muted">Settled figures unavailable.</p>
                  )}
                  {sale && (
                    <p className="text-muted">
                      {flow.settledLanePrices?.length
                        ? flow.settledLanePrices
                            .map(
                              (lane) =>
                                `Clearing price (${lane.book} lane average): ${flowPrice(lane.price)}/${flow.unit}`
                            )
                            .join(" · ")
                        : "Local clearing price unavailable."}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </section>
      )}

      {/*
        Grid items default to min-width:auto, so a buy-row that cannot shrink
        (icon + label + price + "66% on the world market") overflows into the
        make column and paints over it. `min-w-0` lets the track shrink; wrap
        on each row so the trailing stats drop under the label instead of
        colliding. Two columns only from xl, lg was still too tight.
      */}
      <div data-io-grid className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Inputs ───────────────────────────────────────────────────────────*/}
        <section aria-labelledby="io-inputs" className="min-w-0">
          <h3
            id="io-inputs"
            className="mb-2 flex items-center gap-1.5 text-body-lg font-medium text-muted"
          >
            <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden /> Things you buy
          </h3>
          {commodities.demands.length === 0 ? (
            <p className="rounded-lg border border-dashed border-card-border px-3 py-4 text-center text-body-sm text-muted">
              This sector buys nothing on the commodity market.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {commodities.demands.map((f) => (
                <FlowRow
                  key={f.commodity}
                  flow={{ ...f, units: f.units * inputUnitScale }}
                  marketReference={f.billedUnitPrice == null}
                  priceText={flowPrice(f.billedUnitPrice ?? f.marketPrice)}
                  short={shortInputs.has(f.commodity)}
                  shortDetail={
                    f.inputReceipt && f.inputReceipt.missingPerDay > 0 ? (
                      <ShortageDetail flow={f} reading={f.inputReceipt} />
                    ) : null
                  }
                  offers={
                    shortInputs.has(f.commodity) ? (
                      <InputOffersHint
                        flow={f}
                        variant="short"
                        stateId={stateId}
                        stateName={stateName}
                      />
                    ) : null
                  }
                  right={
                    f.inputAvailability != null && f.inputAvailability < 0.999 ? (
                      <InfoTooltip
                        width={280}
                        trigger={
                          <span className="cursor-help border-b border-dotted border-warning/40 text-body-sm font-semibold tabular-nums text-warning">
                            {fmtPct(f.inputAvailability)} on the world market
                          </span>
                        }
                      >
                        <p className="mb-1 font-semibold text-foreground">
                          {fmtPct(f.inputAvailability)} of {f.label} demand is covered
                        </p>
                        <p className="text-muted">
                          This is the WORLD market for {f.label}, not this region. It is what
                          everyone everywhere wants against what everyone everywhere makes.
                        </p>
                      </InfoTooltip>
                    ) : null
                  }
                  badge={
                    f.shortageRatio != null && f.shortageRatio > 1.2 ? (
                      <ShortageBadge ratio={f.shortageRatio} />
                    ) : null
                  }
                />
              ))}
            </ul>
          )}
          {unmarkedInputStop && (
            <p
              data-unmarked-input-stop
              className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground"
            >
              Part of your run stopped for lack of inputs, but no input above is short on the world
              market. The gap is in what this plant could actually buy where it stands, so check the
              sellers offering each input before you pick a contract.
            </p>
          )}
          {costliest && !shortInputs.has(costliest.commodity) && (
            <InputOffersHint flow={costliest} />
          )}
          {showsInputShortfall && commodities.throughput?.bindingInput && (
            <p className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground">
              Last turn, short supply of{" "}
              <span className="font-semibold">
                {COMMODITY_LABELS[commodities.throughput.bindingInput as CommodityType] ??
                  commodities.throughput.bindingInput}
              </span>{" "}
              was the binding input.{" "}
              {inputIdleShare != null && inputIdleShare > 0.005 ? (
                <>
                  It held{" "}
                  <span className="font-semibold tabular-nums">{fmtPct(inputIdleShare)}</span> of
                  your capacity idle, which is the &quot;waiting on inputs&quot; slice in the run
                  meter above.
                </>
              ) : (
                <>It is the &quot;waiting on inputs&quot; slice in the run meter above.</>
              )}{" "}
              The availability limit the game put on these plants was{" "}
              {throttleApplied != null && throttleApplied < 0.999 ? (
                <>
                  <span className="font-semibold tabular-nums">{fmtPct(throttleApplied)}</span>, and
                  a shortage never takes that limit below {fmtPct(throttleFloor)}
                </>
              ) : (
                <>never lower than {fmtPct(throttleFloor)}</>
              )}
              . That floor sits under the limit, not under the run: when the input you can actually
              buy falls short, the run can still be cut below it.
            </p>
          )}
          <OwnSupplyNotes demands={commodities.demands} />
        </section>

        {/* Outputs ──────────────────────────────────────────────────────────*/}
        <section aria-labelledby="io-outputs" className="min-w-0">
          <h3
            id="io-outputs"
            className="mb-2 flex items-center gap-1.5 text-body-lg font-medium text-muted"
          >
            <ArrowUpFromLine className="h-3.5 w-3.5" aria-hidden /> Things you make
          </h3>
          {commodities.supplies.length === 0 ? (
            <p className="rounded-lg border border-dashed border-card-border px-3 py-4 text-center text-body-sm text-muted">
              This sector makes nothing the commodity market tracks.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {commodities.supplies.map((f) => (
                <FlowRow
                  key={f.commodity}
                  flow={{
                    ...f,
                    units:
                      f.settledSales && Number.isFinite(f.settledSales.produced)
                        ? f.settledSales.produced * TURNS_PER_DAY
                        : f.units * outputUnitScale,
                  }}
                  marketReference={
                    f.settledSales
                      ? f.settledSales.sold === 0
                      : realizedOutputPrice == null && !perProductPrice.has(f.commodity)
                  }
                  priceText={flowPrice(
                    f.settledSales
                      ? f.settledSales.sold > 0
                        ? f.settledSales.revenue / f.settledSales.sold
                        : f.marketPrice
                      : (realizedOutputPrice ?? perProductPrice.get(f.commodity) ?? f.marketPrice)
                  )}
                  right={(() => {
                    const settled = f.settledSales;
                    if (settled) {
                      if (!(settled.offered > 0)) return "No units offered last turn";
                      return (
                        <InfoTooltip
                          trigger={
                            <span className="border-b border-dotted border-muted/40 text-body-sm text-muted">
                              {settled.ownSites >= settled.offered - 1e-6
                                ? "Supplied your own sites"
                                : `${fmtPct(settled.sold / settled.offered)} of offers sold`}
                            </span>
                          }
                          width={300}
                        >
                          <p className="text-muted">Last settled turn</p>
                          <p>{fmtUnits(settled.offered, 2)} offered</p>
                          <p>
                            {fmtUnits(settled.sold, 2)} sold outside · {flowPrice(settled.revenue)}{" "}
                            sales
                          </p>
                          <p>{fmtUnits(settled.ownSites, 2)} sent to your sites</p>
                          <p>{fmtUnits(settled.unsold, 2)} unsold</p>
                          {f.outsideBuyers && (
                            <OutsideBuyers
                              reading={f.outsideBuyers}
                              label={f.label}
                              flowPrice={flowPrice}
                            />
                          )}
                        </InfoTooltip>
                      );
                    }
                    const share = soldShareFor(f);
                    const ownSite = f.ownSite;
                    if (share == null && !ownSite) return null;
                    const perOutput = f.soldFraction != null;
                    const ownSiteText = ownSite
                      ? `${ownSiteLabel(ownSite.share)}: ${fmtUnits(ownSite.units)} used by your company (worth about ${price(ownSite.valueAnchor)} ${currencyCode} to your sites)`
                      : null;
                    if (share == null)
                      return <span className="text-body-sm text-muted">{ownSiteText}</span>;
                    return (
                      <InfoTooltip
                        width={280}
                        trigger={
                          <span
                            className={`cursor-help border-b border-dotted border-muted/40 text-body-sm tabular-nums ${
                              share < 0.9 ? "text-warning" : "text-muted"
                            }`}
                          >
                            {perOutput
                              ? `${f.label}: ${fmtPct(share)} of units offered sold`
                              : `${fmtPct(share)} sold`}
                            {f.soldFractionBasis === "estimate" ? " (market estimate)" : ""}
                            {ownSite
                              ? ` · ${ownSiteLabel(ownSite.share)} (worth about ${price(ownSite.valueAnchor)} ${currencyCode} to your sites)`
                              : ""}
                          </span>
                        }
                      >
                        <p className="mb-1 font-semibold text-foreground">
                          {perOutput
                            ? `${fmtPct(share)} of your ${f.label} sold`
                            : `${fmtPct(share)} of everything you make sold`}
                        </p>
                        <p className="text-muted">
                          {perOutput
                            ? "This is this output on its own. Each thing you make can clear at a different rate, so read the rows against each other to find the one that is not moving."
                            : "This sector has not cleared a turn yet, so this is the average across everything you make, not this output on its own."}
                          {f.soldFractionBasis === "estimate"
                            ? " This plant has no settled sales record yet, so this is the market's estimate, not a count of units buyers paid for."
                            : ""}
                        </p>
                        {ownSiteText && (
                          <p className="mt-1 text-muted">
                            {ownSiteText}. No money changes hands for that part, so it adds no
                            revenue here. It is supplying your other sites, not going unsold.
                          </p>
                        )}
                      </InfoTooltip>
                    );
                  })()}
                  badge={null}
                />
              ))}
            </ul>
          )}
          {commodities.supplies.map((f) =>
            f.unsold ? (
              <UnsoldNote
                key={f.commodity}
                unsold={f.unsold}
                label={f.label}
                share={fmtPct(f.unsold.unsoldShare)}
                money={(v) => `${price(v)} ${currencyCode}`}
              />
            ) : null
          )}
        </section>
      </div>

      {/* Deposits (extraction only) ─────────────────────────────────────────*/}
      {isExtraction && capacityRows && capacityRows.length > 0 && (
        <div className="mt-5 border-t border-card-border pt-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-body-lg font-medium text-muted">
            <Pickaxe className="h-3.5 w-3.5" aria-hidden /> What is left in the ground here
          </h3>
          <ul className="space-y-1.5">
            {capacityRows.map((row) => {
              const used = row.capacity > 0 ? Math.min(1, row.desired / row.capacity) : 1;
              return (
                <li
                  key={row.resource}
                  className="rounded-lg border border-card-border bg-background/40 p-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate text-body-sm text-foreground">{row.resource}</span>
                    <span className="shrink-0 text-body-sm tabular-nums text-muted">
                      {fmtUnits(row.desired)} wanted / {fmtUnits(row.capacity)} available
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
                    <div
                      className={`h-full ${row.headroom < 0 ? "bg-error" : "bg-success"}`}
                      style={{ width: `${used * 100}%` }}
                    />
                  </div>
                  {row.headroom < 0 && (
                    <p className="mt-1.5 text-body-sm text-error">
                      Everyone here wants more than the ground holds. Your output is cut to fit.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <DetailsDisclosure className="mt-4">
        <dl className="space-y-1.5 text-body-sm">
          {/* Under plants prices reach profit as the input bill and the sale
              price, not as a margin modifier, so the legacy "net effect of
              prices" figure moved no money and contradicted the cost chain
              (ticket 1448). Show what the prices actually cost instead. */}
          {inputBillSharePct != null && (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Your input bill, as a share of sales revenue</dt>
              <dd className="tabular-nums text-foreground">{inputBillSharePct.toFixed(1)}%</dd>
            </div>
          )}
          {commodities.throughput && (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Share of your planned run the inputs allowed last turn</dt>
              <dd className="tabular-nums text-foreground">
                {fmtPct(commodities.throughput.applied)}
              </dd>
            </div>
          )}
          {commodities.commoditySupplyDemandBlendPct && (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Price blend (world / country / region)</dt>
              <dd className="tabular-nums text-foreground">
                {commodities.commoditySupplyDemandBlendPct.global}% /{" "}
                {commodities.commoditySupplyDemandBlendPct.national}% /{" "}
                {commodities.commoditySupplyDemandBlendPct.local}%
              </dd>
            </div>
          )}
        </dl>
      </DetailsDisclosure>
    </div>
  );
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The company page nets output against use across every site, so it can show
 * a surplus of an input this plant is short of. This says why that output did
 * not reach this plant last turn: one collapsed block for every such input, so
 * several short inputs do not stack paragraphs under the table.
 */
function OwnSupplyNotes({ demands }: { demands: readonly CommodityFlow[] }) {
  const rows = demands.filter(
    (f): f is CommodityFlow & { ownSupply: NonNullable<CommodityFlow["ownSupply"]> } =>
      !!f.ownSupply && f.inputAvailability != null && f.inputAvailability < 0.999
  );
  if (rows.length === 0) return null;
  return (
    <details
      data-own-supply-notes
      className="mt-2 rounded-lg border border-card-border bg-background/40 px-3 py-2 text-body-sm text-foreground"
    >
      <summary className="cursor-pointer">
        Your company makes {listNames(rows.map((f) => f.label))} too. Why it did not cover this
        plant
      </summary>
      {rows.map((f) => (
        <OwnSupplyNote key={f.commodity} label={f.label} ownSupply={f.ownSupply} />
      ))}
    </details>
  );
}

function OwnSupplyNote({
  label,
  ownSupply,
}: {
  label: string;
  ownSupply: NonNullable<CommodityFlow["ownSupply"]>;
}) {
  const where = listNames(ownSupply.sourceStateNames);
  const reasons = new Set(ownSupply.reasons);
  return (
    <div data-own-supply-note={ownSupply.reasons.join(" ")} className="mt-2">
      <p>
        <span className="font-semibold">{label}</span>, made in {where}:
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
        {reasons.has("local_only") && (
          <li>
            It is a local good. It stays in the region where it is made, so it cannot reach this
            plant.
          </li>
        )}
        {reasons.has("sold_first") && (
          <li>
            You chose to sell on the open market first, so outside buyers took{" "}
            {fmtUnits(ownSupply.output?.soldOutside ?? 0, 1)} a day before your sites got any.
            Choose own sites first in the CEO office to change that.
          </li>
        )}
        {reasons.has("used_by_own_sites") && (
          <li>Your own output of {label} was fully used by your other sites.</li>
        )}
        {reasons.has("made_only") && (
          <li>
            Your sites made only {fmtUnits(ownSupply.output?.made ?? 0, 1)} a day. This plant bought
            the rest on the market, and the market could not cover all of it.
          </li>
        )}
        {reasons.has("market_priority") && (
          <li>
            Your supply policy sells it on the market first. Choose own plants first in the CEO
            office to send it to your own plants before anyone else.
          </li>
        )}
        {reasons.has("no_route") && (
          <li>
            None of it was hauled to this region. Your own output only reaches another region along
            freight that actually ran for your company, so this plant bought from the world market
            instead.
          </li>
        )}
        {reasons.has("agreement_reserved") && (
          <li>
            A supply agreement covers part of what this plant needs. Your own plants do not fill
            that part, so when the contract delivers short, the gap is bought on the market.
          </li>
        )}
        {reasons.has("not_enough") && (
          <li>Some of your own output reached this region, but not enough to cover this plant.</li>
        )}
      </ul>
    </div>
  );
}

function ShortageDetail({
  flow,
  reading,
}: {
  flow: CommodityFlow;
  reading: NonNullable<CommodityFlow["inputReceipt"]>;
}) {
  const unit = flow.unit ? `${flow.unit}/day` : "per day";
  return (
    <p data-short-detail={flow.commodity} className="w-full text-body-sm text-muted">
      Last settled turn (turn {reading.turn}): needed {fmtUnits(reading.neededPerDay, 1)}, arrived{" "}
      {fmtUnits(reading.arrivedPerDay, 1)}, missing {fmtUnits(reading.missingPerDay, 1)} {unit}.
      {reading.blocker ? ` ${inputBlockerText(reading.blocker)}` : ""}
    </p>
  );
}

const BELOW_REGIONAL_TEXT: Record<
  NonNullable<NonNullable<NonNullable<CommodityFlow["outsideBuyers"]>["price"]>["belowRegional"]>,
  string
> = {
  ask_below_regional: "Your ask was under the regional price, so sales settled near your ask.",
  book_below_regional:
    "Buyers in your market paid less than the regional price, and sales settled at what they paid.",
  mixed_lanes:
    "Part of your sales went through markets priced under the regional price, which pulls the average down.",
};

function OutsideBuyers({
  reading,
  label,
  flowPrice,
}: {
  reading: NonNullable<CommodityFlow["outsideBuyers"]>;
  label: string;
  flowPrice: (v: number) => string;
}) {
  const { buyers, price } = reading;
  return (
    <div data-outside-buyers className="mt-2 border-t border-card-border pt-2">
      {price && (
        <>
          <p className="font-semibold text-foreground">Price paid</p>
          <p className="text-muted">
            Buyers paid {flowPrice(price.paidUnitPrice)} on average. Your ask was{" "}
            {flowPrice(price.askUnitPrice)}
            {price.bookUnitPrice != null && (
              <>, your market cleared at {flowPrice(price.bookUnitPrice)}</>
            )}
            , and the regional price is {flowPrice(price.regionalUnitPrice)} (
            {price.gapShare >= 0 ? "+" : ""}
            {fmtPct(price.gapShare, 1)} against it).
          </p>
          {price.belowRegional && (
            <p className="text-muted">{BELOW_REGIONAL_TEXT[price.belowRegional]}</p>
          )}
        </>
      )}
      <p className="mt-1 font-semibold text-foreground">Who bought {label}</p>
      {buyers.length === 0 ? (
        <p className="text-muted">No buyer breakdown was recorded for last turn.</p>
      ) : (
        <>
          {buyers.map((b) => (
            <p key={b.kind}>
              {b.name}: {fmtUnits(b.delivered, 1)} a day
            </p>
          ))}
          <p className="text-muted">
            {reading.basis === "plant"
              ? "Your plant's own sales last turn, by who bought them."
              : "Market-wide, from last turn's settlement, not only your plant. Companies are not in this split. This plant's own buyers were not recorded for that turn."}
          </p>
        </>
      )}
    </div>
  );
}

function FlowRow({
  flow,
  priceText,
  right,
  badge,
  short = false,
  shortDetail = null,
  offers = null,
  marketReference = false,
}: {
  flow: CommodityFlow;
  priceText: string;
  marketReference?: boolean;
  right: React.ReactNode;
  badge: React.ReactNode;
  /** Input rows only: this input fell short last turn. */
  short?: boolean;
  /** Input rows only: needed, arrived and missing units, and the blocker. */
  shortDetail?: React.ReactNode;
  /** Input rows only: link to the sellers of a short input. */
  offers?: React.ReactNode;
}) {
  const split = inputSourceSplit(flow.units, flow.inputReceipt?.ownSitePerDay);
  return (
    <li
      data-short-input={short ? flow.commodity : undefined}
      className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-3 py-2 ${
        short ? "border-warning/50 bg-warning/10" : "border-card-border bg-background/40"
      }`}
    >
      <div className="flex w-full min-w-0 items-center gap-2">
        <Link
          href={`/commodity/${flow.commodity}`}
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border text-body-sm font-bold transition-opacity hover:opacity-80 ${flow.colors}`}
          aria-label={`Open the ${flow.label} market`}
        >
          {flow.icon}
        </Link>
        <InfoTooltip
          width={260}
          className="min-w-0 flex-1"
          trigger={
            <span className="block cursor-help truncate border-b border-dotted border-muted/40 text-body-sm text-foreground">
              {flow.label}
            </span>
          }
        >
          <p className="mb-1 font-semibold text-foreground">{flow.label}</p>
          <p className="text-muted">
            {fmtUnits(flow.units, 1)} {flow.unit} a day at {priceText} each.
          </p>
          {flow.priceAttribution && (
            <p className="mt-2 text-muted">
              Global price drivers: inflation {signedPrice(flow.priceAttribution.nominalInflation)},
              scarcity memory {signedPrice(flow.priceAttribution.scarcityMemory)}, current market
              balance {signedPrice(flow.priceAttribution.marketBalance)}, producer input costs{" "}
              {signedPrice(flow.priceAttribution.producerInputCostPassThrough)}, adjustment lag{" "}
              {signedPrice(flow.priceAttribution.adjustmentLag)}
              {flow.priceAttribution.explicitOverride !== 0 && (
                <>, override {signedPrice(flow.priceAttribution.explicitOverride)}</>
              )}
              . These explain the global leg; country and regional conditions set the local price
              shown on this row.
            </p>
          )}
        </InfoTooltip>
      </div>
      {short && (
        <span className="shrink-0 rounded bg-warning/20 px-1.5 py-0.5 text-body-sm font-semibold text-warning">
          Ran short
        </span>
      )}
      {badge && <span className="shrink-0">{badge}</span>}
      <span className="shrink-0 text-body-sm tabular-nums text-muted">
        {split ? (
          <>
            <span className="font-semibold text-foreground">{fmtUnits(flow.units, 1)}</span>{" "}
            {flow.unit ? `${flow.unit}/day` : "per day"}
          </>
        ) : (
          <>
            <span className="font-semibold text-foreground">{fmtUnits(flow.units, 1)}</span>{" "}
            {flow.unit ? `${flow.unit}/day` : "per day"} · {marketReference ? "Market " : ""}
            {priceText}/unit
          </>
        )}
      </span>
      {split && (
        <span data-own-site-split className="w-full text-body-sm text-muted">
          From your own sites: {fmtUnits(split.ownSitePerDay, 1)} a day, no charge
          {split.allOwnSite ? (
            <> · worth about {priceText} each at market</>
          ) : (
            <>
              {" "}
              · Bought: {fmtUnits(split.boughtPerDay, 1)} a day at {priceText} each
            </>
          )}
        </span>
      )}
      {right && <span className="shrink-0">{right}</span>}
      {offers && <span className="shrink-0">{offers}</span>}
      {shortDetail}
    </li>
  );
}
