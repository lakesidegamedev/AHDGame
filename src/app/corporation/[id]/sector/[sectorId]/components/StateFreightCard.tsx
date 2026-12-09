"use client";

import { useTranslations } from "next-intl";
import { Truck } from "lucide-react";
import { InfoTooltip } from "@/components/InfoTooltip";
import {
  estimateSectorFullCapacityOneHopFreightTeu,
  freightLoadStatus,
} from "@/lib/logistics/freightVisibility";
import { fmtTeuEstimate, fmtUnits } from "../lib/plants";
import type { CommodityFlow, PlantsData } from "../types";

interface StateFreightCardProps {
  freightState?: { observedLoad: number; capacity: number; turn: number | null };
  stateName: string;
  plants: PlantsData;
  marketSupplies: CommodityFlow[];
}

function compactTeu(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return Math.round(value).toLocaleString("en-US");
}

/**
 * Dedicated Overview sidebar card for state-level outbound freight load versus
 * capacity, paired with this sector's own one-hop TEU footprint.
 */
export default function StateFreightCard({
  freightState,
  stateName,
  plants,
  marketSupplies,
}: StateFreightCardProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const fullCapacityFreightEstimate = estimateSectorFullCapacityOneHopFreightTeu({
    stateId: "",
    producedUnits: plants.producedUnits,
    capacityUnits: plants.capacityUnits,
    outputByCommodity: Object.fromEntries(
      marketSupplies.map((supply) => [supply.commodity, supply.units])
    ),
  });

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
              Whole-state outbound shipping across all companies. Shipments above 100% capacity pay
              a surcharge; hauling stops at 150% capacity. Local sales use no freight.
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
                {fmtUnits(load)} <span className="text-body-sm font-normal text-muted">TEU</span>
              </span>
            </div>
            <div className="rounded-lg border border-card-border bg-background/50 px-2.5 py-2">
              <span className="block text-body-sm text-muted">Available capacity</span>
              <span className="text-body font-bold tabular-nums text-foreground">
                {fmtUnits(cap)} <span className="text-body-sm font-normal text-muted">TEU</span>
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
                    limit: fmtUnits(freightStatus.limit),
                  })
                : t("freightBlocked", {
                    share: Math.round((freightStatus.share ?? 0) * 100),
                    limit: fmtUnits(freightStatus.limit),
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
              ? `~${fmtTeuEstimate(fullCapacityFreightEstimate)} TEU/day (1-hop)`
              : "0 TEU (wire / pipe)"}
          </span>
        </div>
      )}
    </section>
  );
}
