/**
 * Market lane keys.
 *
 * A lane is one commodity in one book (or one state, for the funded ledger).
 * These keys are used as `Map` keys inside the funded market's own passes, where
 * they are built once per order, per product and per quote level, so a
 * `JSON.stringify` array allocation on every row was a measurable share of a
 * producer turn. Plain concatenation is the same key for every real input: a
 * commodity name and a book or state id never contain the separator.
 */

const LANE_SEPARATOR = "|";

/** One commodity in one book: `state:CA`, `country:DE` or `world`. */
export function laneKeyOf(commodity: string, book: string): string {
  return commodity + LANE_SEPARATOR + book;
}

/** One commodity in one state, empty for a book that is not state scoped. */
export function commodityStateKey(commodity: string, stateId: string | null): string {
  return commodity + LANE_SEPARATOR + (stateId ?? "");
}

/** One pass over settled orders has many rows but few distinct commodity and
 * book pairs. Reuse the resolved value without joining and hashing a new key
 * for each row. The resolver still owns any aliases between two books. */
export function memoizeMarketLane<T extends object>(
  resolve: (commodity: string, book: string) => T
): (commodity: string, book: string) => T {
  const lanes = new Map<string, Map<string, T>>();
  return (commodity, book) => {
    let books = lanes.get(commodity);
    if (!books) {
      books = new Map();
      lanes.set(commodity, books);
    }
    let entry = books.get(book);
    if (!entry) {
      entry = resolve(commodity, book);
      books.set(book, entry);
    }
    return entry;
  };
}
