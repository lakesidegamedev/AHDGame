"use client";

import { AlertTriangle } from "lucide-react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { fmtUnits } from "../lib/plants";
import type { CommodityFlow, Market } from "../types";

const CONCENTRATED_RIVAL_THRESHOLD = 50;

interface SectorAttentionBannerProps {
  unsoldUnits: number;
  supplies?: readonly CommodityFlow[];
  operatingProfitDaily?: number | null;
  deliveryLimited?: boolean;
  market?: Pick<Market, "totalMarket" | "competitors"> | null;
  liquidCurrencyCode?: string | null;
  onOpenPricing?: () => void;
  onOpenMarket?: () => void;
}

/**
 * Top-of-tab triage strip on Sector Overview so CEOs on small viewports see
 * why a site is unsold, losing money, or squeezed by a dominant rival without
 * scrolling below the full PlantPanel first.
 */
export default function SectorAttentionBanner({
  unsoldUnits,
  supplies = [],
  operatingProfitDaily = null,
  deliveryLimited = false,
  market = null,
  liquidCurrencyCode,
  onOpenPricing,
  onOpenMarket,
}: SectorAttentionBannerProps) {
  const { formatAmount, formatPrice, toInternalFrom } = useCurrency();
  const nativeCode = (liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const fmtMoney = (v: number) =>
    formatAmount(nativeCode ? toInternalFrom(v, nativeCode) : v, nativeCode);

  const worstUnsold = supplies.reduce<{
    label: string;
    unsold: NonNullable<CommodityFlow["unsold"]>;
  } | null>((worst, s) => {
    if (!s.unsold || !(s.unsold.unsoldShare > 0)) return worst;
    if (!worst || s.unsold.unsoldShare > worst.unsold.unsoldShare) {
      return { label: s.label, unsold: s.unsold };
    }
    return worst;
  }, null);

  const topRival =
    market && market.totalMarket > 0
      ? market.competitors.reduce<Market["competitors"][number] | null>((best, c) => {
          if (!best || c.marketShare > best.marketShare) return c;
          return best;
        }, null)
      : null;
  const dominantRival =
    topRival && topRival.marketShare >= CONCENTRATED_RIVAL_THRESHOLD ? topRival : null;

  const hasUnsold = unsoldUnits >= 1 || worstUnsold != null;
  const isLosing = operatingProfitDaily != null && operatingProfitDaily < 0;

  if (!hasUnsold && !isLosing && !dominantRival) return null;

  const toneError = isLosing && (!hasUnsold || !deliveryLimited);
  const perTurnLoss = isLosing ? Math.round(operatingProfitDaily / TURNS_PER_DAY) : 0;

  let summary: string;
  if (worstUnsold && !deliveryLimited) {
    const pct = Math.round(worstUnsold.unsold.unsoldShare * 100);
    if (
      worstUnsold.unsold.reason === "ask_above_market" &&
      worstUnsold.unsold.marketUnitPrice != null
    ) {
      summary = `${worstUnsold.label}: ${pct}% unsold. Asked ${formatPrice(worstUnsold.unsold.askUnitPrice)} vs ${formatPrice(worstUnsold.unsold.marketUnitPrice)} market.`;
    } else {
      summary = `${worstUnsold.label}: ${pct}% went unsold last turn (${fmtUnits(unsoldUnits)} units total).`;
    }
  } else if (hasUnsold) {
    summary = deliveryLimited
      ? `${fmtUnits(unsoldUnits)} units went unsold due to delivery limits.`
      : `${fmtUnits(unsoldUnits)} units went unsold last turn.`;
  } else if (isLosing) {
    summary = `Operating at a loss (${fmtMoney(perTurnLoss)}/turn).`;
  } else {
    summary = `${dominantRival!.corporationName} supplies ${Math.round(dominantRival!.marketShare)}% of this market.`;
  }

  return (
    <div
      data-testid="sector-overview-attention"
      role="status"
      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-body-sm ${
        toneError
          ? "border-error/40 bg-error/10 text-foreground"
          : "border-warning/40 bg-warning/10 text-foreground"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <AlertTriangle
          className={`mt-0.5 h-4 w-4 shrink-0 ${toneError ? "text-error" : "text-warning"}`}
          aria-hidden
        />
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium text-foreground">{summary}</p>
          {hasUnsold && isLosing && (
            <p className="text-muted">Operating loss: {fmtMoney(perTurnLoss)}/turn.</p>
          )}
          {(hasUnsold || isLosing) && dominantRival && (
            <p className="text-muted">
              {dominantRival.corporationName} holds {Math.round(dominantRival.marketShare)}% of
              supply.
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {onOpenPricing && (hasUnsold || isLosing) && !deliveryLimited && (
          <button
            type="button"
            onClick={onOpenPricing}
            className="inline-flex min-h-8 items-center rounded-lg border border-primary bg-primary px-3 py-1 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Adjust pricing
          </button>
        )}
        {onOpenMarket && (dominantRival || deliveryLimited) && (
          <button
            type="button"
            onClick={onOpenMarket}
            className="inline-flex min-h-8 items-center rounded-lg border border-card-border bg-card px-3 py-1 text-body-sm font-medium text-foreground hover:bg-card-elevated"
          >
            View market
          </button>
        )}
      </div>
    </div>
  );
}
