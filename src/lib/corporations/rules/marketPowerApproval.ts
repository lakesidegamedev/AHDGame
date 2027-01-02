import type { ActiveModifier } from "@/lib/approval/activeModifier";
import type { MonopolyChargeTotals } from "./monopolyChargeReceipts";
import { assessMonopolyEconomics } from "./monopolyEconomics";

export const MARKET_POWER_APPROVAL_MODIFIER_ID = "market_power_anger";
/** Most approval a government can lose to voters angry at dominant companies. */
export const MARKET_POWER_APPROVAL_CAP = 3;
/** Anger below this is normal business and costs nothing. */
const TOLERATED_PRESSURE = 10;
/** Approval lost per point of anger above the tolerated level. */
const APPROVAL_PER_POINT = 0.05;

export function addMarketPower(
  totals: MonopolyChargeTotals,
  site: {
    countryId: string;
    sales: number;
    marketSharePercent: number | undefined;
    priceMarkup: number | undefined;
    commodity: string | null;
  }
): void {
  if (!(Number.isFinite(site.sales) && site.sales > 0)) return;
  const pressure =
    site.commodity && site.marketSharePercent
      ? assessMonopolyEconomics({
          commodity: site.commodity,
          marketShare: site.marketSharePercent / 100,
          priceMarkup: site.priceMarkup,
        }).antitrustPressure
      : 0;
  const row = totals.get(site.countryId) ?? { charged: 0, paidToRivals: 0 };
  row.sales = (row.sales ?? 0) + site.sales;
  row.angerSales = (row.angerSales ?? 0) + site.sales * pressure;
  totals.set(site.countryId, row);
}

/** Average anger per country, 0 to 100, weighted by what people actually buy. */
export function marketPowerPressure(totals: MonopolyChargeTotals): Map<string, number> {
  const out = new Map<string, number>();
  for (const [countryId, row] of totals)
    if (row.sales) out.set(countryId, Math.round(((row.angerSales ?? 0) / row.sales) * 10) / 10);
  return out;
}

export function marketPowerApprovalModifier(pressure: number | undefined): ActiveModifier | null {
  if (typeof pressure !== "number" || !Number.isFinite(pressure)) return null;
  const effect =
    Math.round(
      Math.min(
        MARKET_POWER_APPROVAL_CAP,
        Math.max(0, pressure - TOLERATED_PRESSURE) * APPROVAL_PER_POINT
      ) * 10
    ) / 10;
  if (effect === 0) return null;
  return {
    id: MARKET_POWER_APPROVAL_MODIFIER_ID,
    label: "Anger at dominant companies",
    effect: -effect,
    marginEffect: 0,
    source: "metric",
    detail: `Companies with little competition are charging high prices (public anger ${Math.round(pressure)} of 100). Competition cases, rival companies or lower prices calm it.`,
  };
}
