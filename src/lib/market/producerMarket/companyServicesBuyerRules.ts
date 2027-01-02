/**
 * Company spending on outside services as funded demand.
 *
 * Head-office overhead, research unlocks and retooling take cash from a company
 * without naming a supplier. Here that cash buys consulting, software, network
 * services and electronics from producers in the next turns.
 *
 * Only part of the overhead is spent. The rest balances the revenue bonuses
 * (home location, state specialisation, sector fit) that no one else pays for,
 * so spending all of it would add money to the economy.
 *
 * Pure: amounts in, per-country purchase lines out. All amounts are in anchor.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import type { CountryFundingRow } from "./groupAdvisoryBuyerRules";

/** Share of last turn's management overhead spent on outside services. */
export const OVERHEAD_SERVICES_SHARE = 0.15;

/** Turns over which a research or retooling payment is spent. */
export const PROJECT_SPEND_TURNS = 24;

/** What the money buys. Weights sum to 1. */
export const COMPANY_SERVICES_BASKET: Readonly<Partial<Record<CommodityType, number>>> = {
  software: 0.45,
  consulting_services: 0.35,
  network_services: 0.1,
  electronics: 0.1,
};

const positive = (x: number | null | undefined): number =>
  typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;

/** Overhead a site paid on its last funded turn, per turn. Its books are daily and in local money. */
export function siteOverheadPerTurn(
  books: { source?: string; turn?: number; managementOverhead?: number } | null | undefined,
  lastTurn: number,
  localPerAnchor: number | undefined
): number {
  const rate = positive(localPerAnchor);
  if (rate === 0 || books?.source !== "funded" || books.turn !== lastTurn) return 0;
  return positive(books.managementOverhead) / (TURNS_PER_DAY * rate);
}

export interface ProjectPayment {
  countryId: string;
  turn: number;
  amountAnchor: number;
}

/** Part of earlier research and retooling payments that is spent on `turn`, per country. */
export function projectSpendDue(
  payments: readonly ProjectPayment[],
  turn: number
): Map<string, number> {
  const due = new Map<string, number>();
  for (const p of payments) {
    const age = turn - p.turn;
    const amount = positive(p.amountAnchor);
    if (!p.countryId || age < 1 || age > PROJECT_SPEND_TURNS || amount === 0) continue;
    due.set(p.countryId, (due.get(p.countryId) ?? 0) + amount / PROJECT_SPEND_TURNS);
  }
  return due;
}

export function companyServicesBuyerFunding(input: {
  /** Management overhead the sites in each country paid last turn. */
  overheadByCountry: ReadonlyMap<string, number>;
  payments: readonly ProjectPayment[];
  turn: number;
}): CountryFundingRow[] {
  const spend = projectSpendDue(input.payments, input.turn);
  for (const [countryId, overhead] of input.overheadByCountry) {
    const amount = positive(overhead) * OVERHEAD_SERVICES_SHARE;
    if (countryId && amount > 0) spend.set(countryId, (spend.get(countryId) ?? 0) + amount);
  }
  return [...spend]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([countryId, amount]) => ({
      countryId,
      fundingLocal: amount,
      lines: Object.entries(COMPANY_SERVICES_BASKET).map(([commodity, weight]) => ({
        commodity: commodity as CommodityType,
        book: "world",
        amountLocal: amount * weight,
      })),
    }));
}
