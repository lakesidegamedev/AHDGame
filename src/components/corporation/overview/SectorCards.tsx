import { SectorCrisisEffects } from "@/components/crises/SectorCrisisEffects";
import { sectorDisplayProfit } from "../sectorSortUtils";
import Image from "next/image";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { STATE_FLAGS } from "@/lib/constants";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { signTone } from "../dense/DenseKit";
import { PlantCount, RunningSoldReading, sectorPlantCount } from "../plantsPresentation";
import { DataBar } from "../dense/InlineViz";
import { sectorMargin, sectorRevenue } from "../overviewModel";
import type { SectorDetail } from "../CorporationPageTypes";

function Figure({
  label,
  children,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
        {label}
      </div>
      <div className={`mt-0.5 truncate font-mono text-body-sm tabular-nums ${className}`}>
        {children}
      </div>
    </div>
  );
}

/**
 * The Overview's sector list on a phone: one card per sector carrying the
 * same figures as the desktop table row.
 */
export function SectorCards({
  sectors,
  corpId,
  plantsMode,
  fogged,
  fmt,
  fmtSigned,
  scale,
  maxRevenue,
  sortKey,
}: {
  sectors: SectorDetail[];
  corpId: string;
  plantsMode: boolean;
  fogged: boolean;
  fmt: (local: number) => string;
  fmtSigned: (local: number) => string;
  scale: (daily: number) => number;
  maxRevenue: number;
  sortKey?: "revenue" | "margin" | "profit" | "share" | "workers";
}) {
  const est = (text: string) => (fogged ? `~${text}` : text);
  return (
    <ul className="divide-y divide-card-border">
      {sectors.map((s) => {
        const flag = STATE_FLAGS[s.stateId];
        const margin = sectorMargin(s);
        const hasRevenue = typeof s.revenue === "number";
        const profit = sectorDisplayProfit(s);
        const isLosing = typeof s.profit === "number" && profit < 0;
        return (
          <li
            key={s._id}
            className={`flex flex-col gap-2.5 border-l-2 py-3.5 pl-3 ${
              isLosing ? "border-l-error/70" : "border-l-transparent"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <Link
                href={`/corporation/${corpId}/sector/${s._id}`}
                className="group flex min-w-0 flex-1 items-center gap-2 font-semibold text-foreground hover:underline"
              >
                {flag && (
                  <Image
                    src={flag}
                    alt=""
                    width={20}
                    height={13}
                    className="h-[13px] w-5 shrink-0 rounded-[2px] object-cover"
                    unoptimized={bypassNextImageOptimization(flag)}
                  />
                )}
                <span className="truncate">{s.displayName ?? s.stateName}</span>
                <ChevronRight
                  className="h-3.5 w-3.5 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                  aria-hidden
                />
              </Link>
              <span className="shrink-0 text-body-sm text-muted">
                {s.sectorLabel}
                {s.embargoSuspended && <span className="ml-1.5 text-error">embargo</span>}
                {s.mothballed && <span className="ml-1.5">mothballed</span>}
              </span>
            </div>
            <SectorCrisisEffects effects={s.crisisEffects} />
            <div className="flex items-baseline justify-between">
              <span className="text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                Revenue
              </span>
              <span className="font-mono text-heading font-semibold tabular-nums text-foreground">
                {hasRevenue ? est(fmt(scale(sectorRevenue(s)))) : "n/a"}
              </span>
            </div>
            {hasRevenue && <DataBar value={sectorRevenue(s)} max={maxRevenue} />}
            <div className={`grid gap-2 ${sortKey === "workers" ? "grid-cols-2" : "grid-cols-3"}`}>
              <Figure label="Margin" className={signTone(margin)}>
                {margin != null ? `${margin.toFixed(1)}%` : "n/a"}
              </Figure>
              <Figure label="Profit" className={signTone(sectorDisplayProfit(s))}>
                {typeof s.profit === "number"
                  ? est(fmtSigned(scale(sectorDisplayProfit(s))))
                  : "n/a"}
              </Figure>
              {plantsMode && sortKey !== "share" ? (
                <Figure label="Plants">
                  <PlantCount sector={s} />
                </Figure>
              ) : (
                <Figure label="Share" className="text-muted">
                  {typeof s.marketSharePercent === "number"
                    ? `${s.marketSharePercent.toFixed(1)}%`
                    : "n/a"}
                </Figure>
              )}
              {sortKey === "workers" && (
                <Figure label="Workers" className="text-muted">
                  {typeof s.workers === "number" ? s.workers.toLocaleString("en-US") : "n/a"}
                </Figure>
              )}
            </div>
            {plantsMode && (
              <RunningSoldReading
                produced={s.producedUnits}
                capacity={s.capacityUnits}
                fill={s.fillRate}
                band={s.fillRateBand}
                ownSiteShare={s.ownSiteShare}
                ownTruckHaulTeu={s.ownTruckHaulTeu}
                plantCount={sectorPlantCount(s)}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
