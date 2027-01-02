/**
 * What governments keep of the charges for dominating a market: the monopoly
 * charge and the dominance cost taken at the sites in a country, less what
 * smaller companies there were paid out of them. Pure.
 */
import type { RevenueEffectLine } from "./revenueEffects";

/** Charge collected and rival payouts per country, in base units per turn. */
export type MonopolyChargeTotals = Map<
  string,
  {
    charged: number;
    paidToRivals: number;
    /** Company sales, and those sales times public anger at the seller (marketPowerApproval). */
    sales?: number;
    angerSales?: number;
  }
>;

const positive = (x: number | undefined): number =>
  typeof x === "number" && Number.isFinite(x) ? Math.max(0, x) : 0;

/** Charge one site paid this turn, read from the same lines its screen shows. */
export function monopolyChargePaid(effects: readonly RevenueEffectLine[] | undefined): number {
  const line = effects?.find((effect) => effect.key === "regulatoryBurden");
  return positive(-(line?.amount ?? 0));
}

export function addMonopolyCharge(
  totals: MonopolyChargeTotals,
  site: {
    countryId: string;
    effects: readonly RevenueEffectLine[] | undefined;
    dominanceCost: number | undefined;
    rivalPayout: number | undefined;
  }
): void {
  const charged = monopolyChargePaid(site.effects) + positive(site.dominanceCost);
  const paidToRivals = positive(site.rivalPayout);
  if (charged <= 0 && paidToRivals <= 0) return;
  const row = totals.get(site.countryId) ?? { charged: 0, paidToRivals: 0 };
  row.charged += charged;
  row.paidToRivals += paidToRivals;
  totals.set(site.countryId, row);
}

/** Treasury receipts per country. A country that paid out more than it took gets nothing. */
export function monopolyChargeReceipts(totals: MonopolyChargeTotals): Map<string, number> {
  const receipts = new Map<string, number>();
  for (const [countryId, row] of totals) {
    const kept = row.charged - row.paidToRivals;
    if (kept > 0) receipts.set(countryId, kept);
  }
  return receipts;
}
