// Reachable books rebuilt from funded orders and fills rather than modelled
// trade, so a country looks supplied only when a funded buyer there could
// actually reach a seller. Units are the price phase's per-turn basis, the
// same basis the funded ledger uses. Pure: rows in, books out.
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import type { ReachableBooks } from "@/lib/trade/reachableBook";
import { reachableDemandUnits } from "@/lib/market/tradePartition";

/** One country's funded book for one commodity, in the price phase's units. */
export interface FundedCountryBookRow {
  countryId: string;
  commodity: string;
  /** Units producers in the country offered on the funded market. */
  supply: number;
  /** Units buyers in the country ordered, before any fill. */
  demand: number;
  /** Units bought from a seller in another country. */
  imports: number;
  /** Units sold to a buyer in another country. */
  exports: number;
  /**
   * `requested`: units buyers asked for, counting a reservation and its
   * public fallback once (`demand` adds both). `funded`: the part of
   * `requested` buyers' shared cash could pay for at their limit prices.
   * `filled`: units buyers in the country actually received.
   */
  requested?: number;
  funded?: number;
  filled?: number;
  /**
   * Measurement only: the part of `requested` that households placed as
   * same-turn substitution after their first choice sold out (spillover).
   * Fill and shortage views subtract it to read first-choice demand. Absent
   * when no spillover order was placed in the row.
   */
  spilloverRequested?: number;
  /**
   * Who the units came from and went to, by kind of account, on the same
   * basis (marketAttributionRules). Each split adds up to its total.
   */
  supplyBy?: import("./marketAttributionRules").UnitsByKind;
  demandBy?: import("./marketAttributionRules").UnitsByKind;
  requestedBy?: import("./marketAttributionRules").UnitsByKind;
  filledBy?: import("./marketAttributionRules").UnitsByKind;
  /**
   * Part of the company supply that is plants' unsold stock from earlier
   * turns offered again, same basis; absent when none (carriedStockByBook).
   */
  carriedStock?: number;
}

/** Compact regional-only market measurements, in settlement units per turn. */
export interface FundedRegionalBookRow {
  stateId: string;
  commodity: string;
  funded: number;
  filled: number;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const positiveFinite = (value: number | null | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * First-choice buyer demand for one country-book row: deduplicated `requested`
 * (falling back to `demand` on rows written before `requested` existed) less
 * same-turn household spillover.
 */
export function fundedBookFirstChoiceDemand(
  row: Pick<FundedCountryBookRow, "demand" | "requested" | "spilloverRequested">
): number {
  const requested = positiveFinite(row.requested ?? row.demand);
  const spillover = Math.min(requested, positiveFinite(row.spilloverRequested));
  return requested - spillover;
}

/**
 * First-choice funded buyer demand for one country-book row: `funded` less
 * same-turn household spillover, capped at first-choice requested demand.
 * Falls back to `fundedBookFirstChoiceDemand` when `funded` is absent.
 */
export function fundedBookFirstChoiceFundedDemand(
  row: Pick<FundedCountryBookRow, "demand" | "requested" | "funded" | "spilloverRequested">
): number {
  const firstChoice = fundedBookFirstChoiceDemand(row);
  if (typeof row.funded !== "number" || !Number.isFinite(row.funded)) return firstChoice;
  const funded = positiveFinite(row.funded);
  const spillover = Math.min(funded, positiveFinite(row.spilloverRequested));
  return Math.min(firstChoice, funded - spillover);
}

/** Deterministic order so a persisted book and its digest do not depend on Map insertion. */
export function sortFundedCountryBookRows(
  rows: readonly FundedCountryBookRow[]
): FundedCountryBookRow[] {
  return [...rows].sort(
    (a, b) => compareText(a.commodity, b.commodity) || compareText(a.countryId, b.countryId)
  );
}

/**
 * Build the reachable book the price phase prices from, keyed exactly like
 * `buildReachableBooks`: supply as offered, demand as reachable order volume.
 * Countries and commodities with no funded activity are omitted, so the price
 * phase skips them the same way it skips an empty modelled book.
 */
export function fundedReachableBooks(
  rows: readonly FundedCountryBookRow[],
  countries: readonly CountryId[],
  commodities: readonly CommodityType[],
  modelled?: ReachableBooks
): ReachableBooks {
  const books: ReachableBooks = new Map();
  for (const country of countries) books.set(country, new Map());
  const known = new Set<string>(countries);
  const wanted = new Set<string>(commodities);
  for (const row of rows) {
    if (!known.has(row.countryId) || !wanted.has(row.commodity)) continue;
    const supply = positiveFinite(row.supply);
    const demand = fundedBookFirstChoiceDemand(row);
    const imports = positiveFinite(row.imports);
    const exports = positiveFinite(row.exports);
    if (supply === 0 && demand === 0 && imports === 0 && exports === 0) continue;
    const blockedSupply = positiveFinite(
      modelled?.get(row.countryId as CountryId)?.get(row.commodity as CommodityType)?.blockedSupply
    );
    books.get(row.countryId as CountryId)!.set(row.commodity as CommodityType, {
      supply,
      demand: reachableDemandUnits(demand, imports, exports),
      domesticDemand: demand,
      imports,
      exports,
      blockedSupply,
      untradedSupply: 0,
      unmetForeignDemand: 0,
    });
  }
  return books;
}

/**
 * Rebuild national supply/demand balances from measured funded country books
 * using the same first-choice demand definition as the market view and
 * reachable books. Includes stateless national buyers (public, military and
 * investment wallets) and places corporate orders in each plant's real country.
 */
export function reconcileFundedCountryLedger<C extends string>(
  baseByCountry: ReadonlyMap<string, ReadonlyMap<C, { supply: number; demand: number }>>,
  rows: readonly FundedCountryBookRow[],
  commodities: readonly C[]
): Map<string, Map<C, { supply: number; demand: number }>> {
  const zeroBook = () =>
    new Map<C, { supply: number; demand: number }>(
      commodities.map((c) => [c, { supply: 0, demand: 0 }])
    );
  const wanted = new Set<string>(commodities);
  const out = new Map<string, Map<C, { supply: number; demand: number }>>();
  for (const countryId of baseByCountry.keys()) {
    out.set(countryId, zeroBook());
  }
  for (const row of rows) {
    if (!wanted.has(row.commodity)) continue;
    const countryBook = out.get(row.countryId) ?? zeroBook();
    const cur = countryBook.get(row.commodity as C) ?? { supply: 0, demand: 0 };
    countryBook.set(row.commodity as C, {
      supply: cur.supply + positiveFinite(row.supply),
      demand: cur.demand + fundedBookFirstChoiceDemand(row),
    });
    out.set(row.countryId, countryBook);
  }
  return out;
}

/**
 * Dark-by-default selector: the modelled book stays in force unless the stage
 * is on AND the funded market published a book for the turn. Absent rows on an
 * early funded turn fall back rather than zeroing every price.
 */
export function selectFundedReachableBooks(input: {
  stage: number | undefined;
  rows: readonly FundedCountryBookRow[] | undefined;
  countries: readonly CountryId[];
  commodities: readonly CommodityType[];
  modelled: ReachableBooks;
}): ReachableBooks {
  if ((input.stage ?? 0) < 1 || !input.rows || input.rows.length === 0) return input.modelled;
  return fundedReachableBooks(input.rows, input.countries, input.commodities, input.modelled);
}
