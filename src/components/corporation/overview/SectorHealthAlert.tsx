"use client";

import Link from "next/link";
import { MONEY_PERIOD_SUFFIX, scaleMoney, type MoneyPeriod } from "@/lib/constants/moneyTimescale";
import type { CorpTabId, SectorDetail } from "../CorporationPageTypes";
import { DenseSection, SmallButton } from "../dense/DenseKit";
import { summarizeSectorHealth } from "./sectorHealthAlertModel";

interface SectorHealthAlertProps {
  corpId: string;
  sectors: readonly SectorDetail[];
  isCeo: boolean;
  fogged: boolean;
  periodView: MoneyPeriod;
  onTabChange: (tab: CorpTabId) => void;
  fmt: (local: number) => string;
}

/**
 * Surfaces unsold output, delivery bottlenecks, and losing sectors directly on
 * the corporation overview for every CEO (hand-run or autopilot), avoiding
 * inbox notification spam.
 */
export function SectorHealthAlert({
  corpId,
  sectors,
  isCeo,
  fogged,
  periodView,
  onTabChange,
  fmt,
}: SectorHealthAlertProps) {
  if (!isCeo || fogged || sectors.length === 0) return null;

  const summary = summarizeSectorHealth(sectors);
  const { activeCount, lowSales, deliveryLimited, losing, totalLossDaily } = summary;
  if (lowSales.length === 0 && deliveryLimited.length === 0 && losing.length === 0) {
    return null;
  }

  const worstLowSales = lowSales[0] ?? null;
  const worstDelivery = deliveryLimited[0] ?? null;
  const worstLosing = losing[0] ?? null;
  const primarySector = worstLowSales ?? worstLosing ?? worstDelivery;
  const suffix = MONEY_PERIOD_SUFFIX[periodView];

  return (
    <DenseSection
      title="Operations attention"
      meta={`${activeCount} active ${activeCount === 1 ? "sector" : "sectors"}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {primarySector && (
            <Link
              href={`/corporation/${corpId}/sector/${primarySector.sectorId}`}
              className="rounded border border-card-border px-2.5 py-1 text-body-sm font-medium text-primary hover:bg-card-elevated"
            >
              Inspect {primarySector.label}
            </Link>
          )}
          <SmallButton onClick={() => onTabChange("sectors")}>Open sectors</SmallButton>
        </div>
      }
    >
      <div
        data-testid="corp-sector-health-alert"
        className="space-y-1.5 rounded-lg border border-warning/35 bg-warning/10 px-3.5 py-2.5 text-body-sm text-foreground"
      >
        {worstLowSales && (
          <p>
            <strong>
              {lowSales.length} of {activeCount} active {activeCount === 1 ? "sector" : "sectors"}{" "}
              sold under half of output
            </strong>{" "}
            (lowest:{" "}
            <Link
              href={`/corporation/${corpId}/sector/${worstLowSales.sectorId}`}
              className="font-semibold text-primary underline decoration-dotted underline-offset-2"
            >
              {worstLowSales.label}
            </Link>{" "}
            at {Math.round((worstLowSales.placedShare ?? 0) * 100)}% placed). Check pricing and
            local demand.
          </p>
        )}
        {worstDelivery && (
          <p>
            <strong>
              {deliveryLimited.length} {deliveryLimited.length === 1 ? "sector is" : "sectors are"}{" "}
              delivery limited
            </strong>{" "}
            (lowest:{" "}
            <Link
              href={`/corporation/${corpId}/sector/${worstDelivery.sectorId}`}
              className="font-semibold text-primary underline decoration-dotted underline-offset-2"
            >
              {worstDelivery.label}
            </Link>{" "}
            at {Math.round((worstDelivery.placedShare ?? 0) * 100)}% placed). Buyers in other
            regions could not be reached.
          </p>
        )}
        {worstLosing && (
          <p>
            <strong>
              {losing.length} {losing.length === 1 ? "sector is" : "sectors are"} losing money
            </strong>{" "}
            (-{fmt(Math.round(scaleMoney(totalLossDaily, periodView)))}
            {suffix} combined; largest loss:{" "}
            <Link
              href={`/corporation/${corpId}/sector/${worstLosing.sectorId}`}
              className="font-semibold text-primary underline decoration-dotted underline-offset-2"
            >
              {worstLosing.label}
            </Link>{" "}
            at -{fmt(Math.round(scaleMoney(-worstLosing.profitDaily, periodView)))}
            {suffix}).
          </p>
        )}
      </div>
    </DenseSection>
  );
}
