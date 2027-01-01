/**
 * Trial reopening: an NPP company reopens one closed site when comparable open
 * sites make money, and keeps it only if it does too.
 *
 * The other restart rules wait for a shortage, and markets that stock far more
 * than they sell never read as short. Trials are paced per market because a
 * reopened site competes with the sites it copies.
 *
 * Plain data in, plain data out: no clock, rng or ambient state.
 */
import { FUNDED_SALE_EVIDENCE_MAX_AGE_TURNS, type FundedReceiptLike } from "./fundedSellThrough";

/** Turns a reopened site runs before the closing rules may judge it: one game day. */
export const TRIAL_REOPEN_TURNS = 24;
/**
 * Turns after a trial ends before the same site may be tried again: one game
 * week, so a company whose sites always lose is not paying for trials nonstop.
 */
export const TRIAL_REOPEN_COOLDOWN_TURNS = 168;
/** Comparable sites needed before their results count as evidence. */
export const TRIAL_REOPEN_MIN_PEERS = 3;
/** Share of comparable sites that must be profitable, so one giant cannot carry the reading. */
export const TRIAL_REOPEN_MIN_PROFITABLE_SHARE = 2 / 3;
/** Profit over revenue the comparable sites must earn together. */
export const TRIAL_REOPEN_MIN_PEER_MARGIN = 0.1;
/** Sites on trial at once, as a share of the comparable sites already running. */
export const TRIAL_REOPEN_MAX_PEER_SHARE = 0.1;

export interface TrialReceiptLike extends FundedReceiptLike {
  revenue?: number | null;
  profit?: number | null;
}

export interface TrialSiteLike {
  _id: { toString(): string };
  countryId?: string | null;
  sectorType: string;
  strategyId?: string | null;
  mothballed?: boolean | null;
  embargoSuspended?: boolean | null;
  trialReopenedTurn?: number | null;
  producerSettlement?: TrialReceiptLike | null;
}

interface MarketTally {
  peers: number;
  profitable: number;
  revenue: number;
  profit: number;
  onTrial: Set<string>;
}

/** Trial evidence and places for one turn, shared by every company in the pass. */
export interface TrialReopenBook {
  /** Margin of the comparable sites when this one may be tried now, else null. */
  marginFor(site: TrialSiteLike, countryId: string): number | null;
  /** Take a trial place. Repeating it for the same site takes no second place. */
  claim(site: TrialSiteLike, countryId: string): void;
}

function marketKey(site: TrialSiteLike, countryId: string): string {
  return `${site.countryId ?? countryId}|${site.sectorType}|${site.strategyId ?? "standard"}`;
}

function amount(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** The site's receipt when it is from this world and recent enough to act on. */
function freshReceipt(
  site: TrialSiteLike,
  worldEpoch: string,
  turn: number
): TrialReceiptLike | null {
  const receipt = site.producerSettlement;
  if (!receipt || receipt.worldEpoch !== worldEpoch || receipt.turn == null) return null;
  return turn - receipt.turn <= FUNDED_SALE_EVIDENCE_MAX_AGE_TURNS ? receipt : null;
}

/** True while a reopened site is still on trial. */
export function inTrialReopen(
  site: Pick<TrialSiteLike, "trialReopenedTurn">,
  turn: number
): boolean {
  return site.trialReopenedTurn != null && turn < site.trialReopenedTurn + TRIAL_REOPEN_TURNS;
}

/**
 * True when a site that came back on trial is earning its place. Low
 * sell-through is normal where sites carry far more than they sell, so the
 * low-sales closing rules leave it open while it sells at a profit.
 */
export function trialIsPaying(
  site: TrialSiteLike,
  worldEpoch: string | null | undefined,
  turn: number
): boolean {
  if (site.trialReopenedTurn == null || !worldEpoch) return false;
  const receipt = freshReceipt(site, worldEpoch, turn);
  return receipt != null && amount(receipt.soldUnits) > 0 && amount(receipt.profit) > 0;
}

/** Read every site once and answer trial questions for the whole pass. */
export function buildTrialReopenBook(
  sites: readonly TrialSiteLike[],
  worldEpoch: string,
  turn: number
): TrialReopenBook {
  const markets = new Map<string, MarketTally>();
  for (const site of sites) {
    if (site.mothballed === true || !site.countryId) continue;
    const key = marketKey(site, site.countryId);
    const market = markets.get(key) ?? {
      peers: 0,
      profitable: 0,
      revenue: 0,
      profit: 0,
      onTrial: new Set<string>(),
    };
    markets.set(key, market);
    if (inTrialReopen(site, turn)) {
      market.onTrial.add(site._id.toString());
      continue;
    }
    const receipt = freshReceipt(site, worldEpoch, turn);
    if (!receipt || !(amount(receipt.soldUnits) > 0) || !(amount(receipt.revenue) > 0)) continue;
    market.peers += 1;
    if (amount(receipt.profit) > 0) market.profitable += 1;
    market.revenue += amount(receipt.revenue);
    market.profit += amount(receipt.profit);
  }

  return {
    marginFor(site, countryId) {
      if (site.mothballed !== true || site.embargoSuspended === true) return null;
      const last = site.trialReopenedTurn;
      if (last != null && turn < last + TRIAL_REOPEN_TURNS + TRIAL_REOPEN_COOLDOWN_TURNS) {
        return null;
      }
      const market = markets.get(marketKey(site, countryId));
      if (!market || market.peers < TRIAL_REOPEN_MIN_PEERS) return null;
      if (market.profitable / market.peers < TRIAL_REOPEN_MIN_PROFITABLE_SHARE) return null;
      const margin = market.profit / market.revenue;
      if (margin < TRIAL_REOPEN_MIN_PEER_MARGIN) return null;
      const places = Math.max(1, Math.floor(market.peers * TRIAL_REOPEN_MAX_PEER_SHARE));
      if (!market.onTrial.has(site._id.toString()) && market.onTrial.size >= places) return null;
      return margin;
    },
    claim(site, countryId) {
      markets.get(marketKey(site, countryId))?.onTrial.add(site._id.toString());
    },
  };
}

/**
 * The closed site to try this turn: one never tried before one that was, then
 * the market with the best margin, then the lowest id.
 */
export function chooseTrialReopen<S extends TrialSiteLike>(
  sites: readonly S[],
  book: TrialReopenBook,
  countryId: string
): S | null {
  let best: { site: S; margin: number } | null = null;
  for (const site of sites) {
    const margin = book.marginFor(site, countryId);
    if (margin == null) continue;
    if (best == null) {
      best = { site, margin };
      continue;
    }
    const order =
      (site.trialReopenedTurn ?? -1) - (best.site.trialReopenedTurn ?? -1) ||
      best.margin - margin ||
      (site._id.toString() < best.site._id.toString() ? -1 : 1);
    if (order < 0) best = { site, margin };
  }
  return best?.site ?? null;
}
