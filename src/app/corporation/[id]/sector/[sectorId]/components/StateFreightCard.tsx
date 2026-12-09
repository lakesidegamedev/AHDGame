"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Truck } from "lucide-react";
import { InfoTooltip } from "@/components/InfoTooltip";
import { bookPerTurn } from "@/lib/commodities/perTurnUnits";
import {
  estimateSectorFullCapacityOneHopFreightTeu,
  freightLoadStatus,
} from "@/lib/logistics/freightVisibility";
import {
  isFundedFreightState,
  summarizeFundedFreightState,
  type FundedFreightState,
  type SectorFreightState,
} from "@/lib/logistics/rules/stateFreightView";
import { fmtTeuEstimate, fmtUnits } from "../lib/plants";
import type { CommodityFlow, PlantsData } from "../types";

interface StateFreightCardProps {
  freightState?: SectorFreightState;
  stateName: string;
  plants: PlantsData;
  marketSupplies: CommodityFlow[];
}

function compactTeu(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "0";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  if (abs < 10) return `${sign}${fmtUnits(abs, 1)}`;
  return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
}

function fmtSignedTeu(value: number): string {
  const digits = Math.abs(value) > 0 && Math.abs(value) < 10 ? 1 : 0;
  const formatted = fmtUnits(Math.abs(value), digits);
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `-${formatted}`;
  return formatted;
}

function fmtTeuValue(value: number): string {
  const digits = value > 0 && value < 10 ? 1 : 0;
  return fmtUnits(value, digits);
}

function FundedStateFreightCard({
  freightState,
  stateName,
}: {
  freightState: FundedFreightState;
  stateName: string;
}) {
  const summary = summarizeFundedFreightState(freightState);

  const pillTone =
    summary.status === "state_short"
      ? "border-warning/35 bg-warning/10 text-warning"
      : summary.status === "covered"
        ? "border-success/35 bg-success/10 text-success"
        : "border-card-border bg-background/60 text-foreground";

  const pillLabel =
    summary.status === "state_short"
      ? "State short"
      : summary.status === "national_short"
        ? "Surplus locally"
        : summary.status === "covered"
          ? "Covered"
          : "No local market";

  const hasVolume = summary.stateSupply > 0 || summary.stateDemand > 0;
  const note =
    summary.status === "national_short"
      ? `Local buyers in ${stateName} are covered; extra supply here sells into the tight ${freightState.countryId} national book.`
      : summary.status === "state_short"
        ? `Local freight demand in ${stateName} exceeds local supply; shortfalls draw from the ${freightState.countryId} national book.`
        : null;

  return (
    <section
      className="space-y-3 rounded-xl border border-card-border bg-card p-4"
      aria-label="State freight"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Truck className="h-4 w-4 shrink-0 text-muted" aria-hidden />
          <h2 className="text-body-lg font-bold text-foreground">State freight</h2>
          <InfoTooltip
            width={260}
            trigger={
              <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                ?
              </span>
            }
          >
            <p className="text-body-sm text-muted">
              Freight trades on each country&apos;s market, with local buyers filled in-state first.
              Extra supply in a state spills into the national book. All figures are per turn and
              match the Freight commodity page.
            </p>
          </InfoTooltip>
        </div>
        <span
          className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-body-sm font-semibold ${pillTone}`}
        >
          {pillLabel}
        </span>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-baseline justify-between gap-2 text-body-sm">
          <span className="text-muted">
            {stateName}
            {freightState.turn != null ? ` (T${freightState.turn})` : ""}
          </span>
          <span
            className={`font-semibold tabular-nums ${
              summary.stateBalance < 0 ? "text-warning" : "text-foreground"
            }`}
          >
            {fmtSignedTeu(summary.stateBalance)} TEU/turn
          </span>
        </div>

        {hasVolume && (
          <div
            className="flex h-2 w-full overflow-hidden rounded-full bg-track"
            role="img"
            aria-label={`${stateName} freight supply ${fmtTeuValue(summary.stateSupply)} versus demand ${fmtTeuValue(summary.stateDemand)} TEU per turn`}
          >
            <div className="h-full bg-success/75" style={{ width: `${summary.stateSupplyPct}%` }} />
            <div className="h-full flex-1 bg-warning/75" />
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-card-border bg-background/50 px-2.5 py-2">
            <span className="block text-body-sm text-muted">State supply</span>
            <span className="text-body font-bold tabular-nums text-foreground">
              {fmtTeuValue(summary.stateSupply)}{" "}
              <span className="text-body-sm font-normal text-muted">TEU/turn</span>
            </span>
          </div>
          <div className="rounded-lg border border-card-border bg-background/50 px-2.5 py-2">
            <span className="block text-body-sm text-muted">State demand</span>
            <span className="text-body font-bold tabular-nums text-foreground">
              {fmtTeuValue(summary.stateDemand)}{" "}
              <span className="text-body-sm font-normal text-muted">TEU/turn</span>
            </span>
          </div>
        </div>
      </div>

      <div className="space-y-1.5 border-t border-card-border pt-3 text-body-sm">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted">National book ({freightState.countryId})</span>
          <span
            className={`font-semibold tabular-nums ${
              summary.countryBalance < 0 ? "text-warning" : "text-foreground"
            }`}
          >
            {summary.countryBalance > 0 ? "+" : ""}
            {compactTeu(summary.countryBalance)} TEU/turn
          </span>
        </div>
        <p className="tabular-nums text-muted">
          {fmtTeuValue(summary.countrySupply)} supply / {fmtTeuValue(summary.countryDemand)} demand
          TEU/turn
        </p>
        {note && <p className="text-muted">{note}</p>}
        <Link
          href="/commodity/freight"
          className="inline-block font-medium text-primary hover:underline"
        >
          View freight market
        </Link>
      </div>
    </section>
  );
}

/**
 * Overview sidebar card for state-level freight conditions. Shows the settled
 * state and national freight market balance on funded worlds, and outbound
 * sourcing load versus capacity on legacy plants worlds, always per turn.
 */
export default function StateFreightCard({
  freightState,
  stateName,
  plants,
  marketSupplies,
}: StateFreightCardProps) {
  const t = useTranslations("corporations.sectorInvestment");

  if (isFundedFreightState(freightState)) {
    return <FundedStateFreightCard freightState={freightState} stateName={stateName} />;
  }

  const dailyOneHopEstimate = estimateSectorFullCapacityOneHopFreightTeu({
    stateId: "",
    producedUnits: plants.producedUnits,
    capacityUnits: plants.capacityUnits,
    outputByCommodity: Object.fromEntries(
      marketSupplies.map((supply) => [supply.commodity, supply.units])
    ),
  });
  const fullCapacityFreightEstimate =
    dailyOneHopEstimate == null ? null : bookPerTurn(dailyOneHopEstimate);

  if (!freightState && fullCapacityFreightEstimate == null) return null;

  const freightStatus = freightState
    ? freightLoadStatus(freightState.observedLoad, freightState.capacity)
    : null;

  const cap = Math.max(0, freightState?.capacity ?? 0);
  const load = Math.max(0, freightState?.observedLoad ?? 0);
  const maxCap = cap * 1.5;
  const share = cap > 0 ? load / cap : 0;
  const pct = Math.round(share * 100);
  // Dual-zone track: 0..100% capacity occupies 66.7% width, 100..150% overflow occupies 33.3%.
  const normalWidth = maxCap > 0 ? (Math.min(load, cap) / maxCap) * 100 : 0;
  const overflowWidth =
    maxCap > 0 && load > cap ? (Math.min(load - cap, cap * 0.5) / maxCap) * 100 : 0;

  const pillTone =
    freightStatus?.status === "blocked"
      ? "border-error/40 bg-error/10 text-error"
      : freightStatus?.status === "congested"
        ? "border-warning/40 bg-warning/10 text-warning"
        : "border-success/35 bg-success/10 text-success";

  const pillLabel =
    freightStatus?.status === "blocked"
      ? "Blocked 150%"
      : freightStatus?.status === "congested"
        ? `Congested +${Math.round(freightStatus.surcharge * 100)}%`
        : "Normal";

  return (
    <section
      className="space-y-3 rounded-xl border border-card-border bg-card p-4"
      aria-label="State freight"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Truck className="h-4 w-4 shrink-0 text-muted" aria-hidden />
          <h2 className="text-body-lg font-bold text-foreground">State freight</h2>
          <InfoTooltip
            width={260}
            trigger={
              <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                ?
              </span>
            }
          >
            <p className="text-body-sm text-muted">
              Whole-state outbound shipping per turn across all companies. Shipments above 100%
              capacity pay a surcharge; hauling stops at 150% capacity. Local sales use no freight.
            </p>
          </InfoTooltip>
        </div>
        {freightStatus && (
          <span
            className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-body-sm font-semibold ${pillTone}`}
          >
            {pillLabel}
          </span>
        )}
      </div>

      {freightState && (
        <div className="space-y-2.5">
          <div className="flex items-baseline justify-between text-body-sm">
            <span className="text-muted">
              {stateName} load
              {freightState.turn != null ? ` (T${freightState.turn})` : ""}
            </span>
            <span
              className={`font-bold tabular-nums ${
                freightStatus?.status === "blocked"
                  ? "text-error"
                  : freightStatus?.status === "congested"
                    ? "text-warning"
                    : "text-success"
              }`}
            >
              {cap > 0 ? `${pct}%` : "No capacity"}
            </span>
          </div>

          {cap > 0 && (
            <div className="relative pt-1">
              <div
                className="relative h-3 w-full overflow-hidden rounded-full bg-track"
                role="img"
                aria-label={`${stateName} freight load at ${pct}% of capacity`}
              >
                <div
                  className="absolute left-0 top-0 h-full bg-success transition-[width] duration-300"
                  style={{ width: `${normalWidth}%` }}
                />
                {overflowWidth > 0 && (
                  <div
                    className={`absolute top-0 h-full transition-[width] duration-300 ${
                      freightStatus?.status === "blocked" ? "bg-error" : "bg-warning"
                    }`}
                    style={{ left: "66.6667%", width: `${overflowWidth}%` }}
                  />
                )}
              </div>
              <div
                className="pointer-events-none absolute top-0 h-4 w-0.5 bg-foreground/70"
                style={{ left: "66.6667%" }}
                aria-hidden
              />
              <div className="mt-1 flex justify-between text-body-sm tabular-nums text-muted">
                <span>0</span>
                <span className="font-medium text-foreground">Cap: {compactTeu(cap)}</span>
                <span>Max: {compactTeu(maxCap)}</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-card-border bg-background/50 px-2.5 py-2">
              <span className="block text-body-sm text-muted">Freight needed</span>
              <span className="text-body font-bold tabular-nums text-foreground">
                {fmtTeuValue(load)}{" "}
                <span className="text-body-sm font-normal text-muted">TEU/turn</span>
              </span>
            </div>
            <div className="rounded-lg border border-card-border bg-background/50 px-2.5 py-2">
              <span className="block text-body-sm text-muted">Available capacity</span>
              <span className="text-body font-bold tabular-nums text-foreground">
                {fmtTeuValue(cap)}{" "}
                <span className="text-body-sm font-normal text-muted">TEU/turn</span>
              </span>
            </div>
          </div>

          {freightStatus && freightStatus.status !== "normal" && (
            <p
              role="status"
              className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-body-sm text-foreground"
            >
              {freightStatus.status === "congested"
                ? t("freightCongested", {
                    share: Math.round((freightStatus.share ?? 0) * 100),
                    surcharge: Math.round(freightStatus.surcharge * 100),
                    limit: fmtTeuValue(freightStatus.limit),
                  })
                : t("freightBlocked", {
                    share: Math.round((freightStatus.share ?? 0) * 100),
                    limit: fmtTeuValue(freightStatus.limit),
                  })}
            </p>
          )}
        </div>
      )}

      {fullCapacityFreightEstimate != null && (
        <div className="flex items-center justify-between gap-2 border-t border-card-border pt-3 text-body-sm">
          <InfoTooltip
            width={270}
            trigger={
              <span className="cursor-help border-b border-dotted border-muted/50 text-muted">
                This sector needs
              </span>
            }
          >
            <p className="text-body-sm text-muted">
              {fullCapacityFreightEstimate > 0
                ? t("freightOneHopEstimate", {
                    estimate: fmtTeuEstimate(fullCapacityFreightEstimate),
                  })
                : t("freightNoneEstimate")}
            </p>
          </InfoTooltip>
          <span className="font-semibold tabular-nums text-foreground">
            {fullCapacityFreightEstimate > 0
              ? `~${fmtTeuEstimate(fullCapacityFreightEstimate)} TEU/turn (1-hop)`
              : "0 TEU (wire / pipe)"}
          </span>
        </div>
      )}
    </section>
  );
}
