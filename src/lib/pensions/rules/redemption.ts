/** What a scheme sells to pay its pensioners, and where the payment lands. Pure. */
import { PENSION_LIQUIDITY_BUFFER_TURNS } from "../rules";

/** Most of a fund's spare cash one scheme may draw in a turn, so other holders can still sell. */
export const PENSION_REDEMPTION_MAX_FUND_CASH_SHARE = 0.1;

export interface SchemeFundHolding {
  fundId: string;
  units: number;
  navAnchor: number;
  fundCashAnchor: number;
}

export interface SchemeUnitSale {
  fundId: string;
  units: number;
  navAnchor: number;
  proceedsAnchor: number;
}

const positive = (x: number): number => (Number.isFinite(x) ? Math.max(0, x) : 0);

/**
 * Whole units to sell so the scheme can pay this turn and hold its usual cash
 * buffer again. Sales happen only when cash cannot cover what is due, which
 * keeps a scheme from selling and rebuying around the buffer.
 */
export function planSchemeUnitSales(input: {
  cashAnchor: number;
  benefitsDueAnchor: number;
  holdings: readonly SchemeFundHolding[];
}): SchemeUnitSale[] {
  const cash = positive(input.cashAnchor);
  const due = positive(input.benefitsDueAnchor);
  if (due <= 0 || cash >= due) return [];
  let needed = due * PENSION_LIQUIDITY_BUFFER_TURNS - cash;
  const sales: SchemeUnitSale[] = [];
  const ordered = [...input.holdings].sort(
    (a, b) => b.units * b.navAnchor - a.units * a.navAnchor || (a.fundId < b.fundId ? -1 : 1)
  );
  for (const holding of ordered) {
    const nav = positive(holding.navAnchor);
    if (nav <= 0 || needed <= 0) continue;
    const affordable = Math.floor(
      (positive(holding.fundCashAnchor) * PENSION_REDEMPTION_MAX_FUND_CASH_SHARE) / nav
    );
    const units = Math.min(
      Math.floor(positive(holding.units)),
      affordable,
      Math.ceil(needed / nav)
    );
    if (units < 1) continue;
    const proceedsAnchor = units * nav;
    sales.push({ fundId: holding.fundId, units, navAnchor: nav, proceedsAnchor });
    needed -= proceedsAnchor;
  }
  return sales;
}

/** Splits a payment over household wallets by where people live. Shares sum to the amount. */
export function splitPensionPayment(
  amount: number,
  wallets: readonly { walletId: string; population: number }[]
): { walletId: string; amount: number }[] {
  const total = positive(amount);
  if (total <= 0 || wallets.length === 0) return [];
  const people = wallets.reduce((sum, wallet) => sum + positive(wallet.population), 0);
  const shares = wallets.map((wallet) => ({
    walletId: wallet.walletId,
    amount: total * (people > 0 ? positive(wallet.population) / people : 1 / wallets.length),
  }));
  return shares.filter((share) => share.amount > 0);
}
