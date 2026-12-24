/**
 * Merger review (C3) — constants and the pure rules.
 *
 * When two corporations become ONE (an agreed whole-corp acquisition, or the
 * squeeze-out that ends a hostile takeover), the combined firm may hold a share
 * of a national industry that the state will not tolerate. Merger review is the
 * channel where that gets decided by a named officeholder rather than by the
 * engine.
 *
 * Gating is on OWNERSHIP + MARKETIZATION, never on a country list (see
 * `ahd-b4-scrutiny-rework-spec`). A deal is reviewable only when both sides are
 * privately owned and the reviewing country's corporate market is not
 * state-controlled. In a command economy the whole feature is inert — the state
 * already owns the firms, so consolidating two of them is an administrative
 * reorganisation, not a transaction anyone approves. That is the correct
 * outcome, not a gap.
 */

import type { CountryId } from "@/lib/constants/countries";

/**
 * The antitrust law whose 0-4 enacted level sets the merger trip threshold,
 * per country. Countries absent here have no antitrust statute and no merger
 * review (same fail-open contract as `RESERVE_LAW_BY_COUNTRY`).
 *
 * This is each country's EXISTING competition primary, not a new statute:
 * that law already is the antitrust dial. RU and DD map to their own
 * competition primary; merger review is inert there, but the mapping stays
 * uniform rather than a special case.
 */
export const ANTITRUST_LAW_BY_COUNTRY: Partial<Record<CountryId, string>> = {
  US: "us.economy.competition.primary",
  UK: "uk.economy.competition.primary",
  RU: "ru.economy.competition.primary",
  DD: "dd.economy.competition.primary",
  CA: "ca.economy.competition.primary",
  DE: "de.economy.competition.primary",
  JP: "jp.economy.competition.primary",
  CN: "cn.economy.competition.primary",
};

/**
 * The cabinet seat that decides a referral, per country. Era-gated seat NAMES
 * resolve through `resolveSeatName`; the seat ID is stable across eras.
 *
 * US: the Attorney General (antitrust is a Justice Department function).
 * UK: the Board of Trade seat, which becomes Trade and Industry and then
 *     Business — one seat id, four era names.
 * RU/DD: Internal Trade, the ministry that would referee a market that these
 *     countries only have when the command-economy dial says they do.
 */
export const MERGER_AUTHORITY_SEAT_BY_COUNTRY: Partial<Record<CountryId, string>> = {
  US: "attorney_general",
  UK: "business_secretary",
  RU: "minister_of_internal_trade",
  DD: "minister_of_internal_trade",
  CA: "minister_of_industry",
  DE: "economy_minister",
  JP: "economy_minister",
  // Every other legislature reviews under its Competition Act (mechanicalLaws),
  // refereed by the trade, industry or economy portfolio.
  IE: "minister_for_enterprise",
  CN: "minister_of_commerce",
  NG: "minister_of_trade_industry",
  FR: "minister_of_trade_industry",
  IT: "minister_of_trade_industry",
  ES: "minister_of_trade_industry",
  SE: "minister_of_trade_industry",
  TR: "minister_of_trade_industry",
  GR: "minister_of_trade_industry",
  AT: "minister_of_trade_industry",
  FI: "minister_of_trade_industry",
  BR: "minister_of_trade_industry",
  PL: "minister_of_internal_trade",
  HU: "minister_of_internal_trade",
  RO: "minister_of_internal_trade",
  BG: "minister_of_internal_trade",
  CS: "minister_of_internal_trade",
  YU: "minister_of_internal_trade",
  UKR: "minister_of_internal_trade",
  BLR: "minister_of_internal_trade",
  BAL: "minister_of_internal_trade",
};

/**
 * Does this cabinet seat hold the competition authority in this country?
 *
 * Derived from the one seat map so no second list can drift from it. Says
 * nothing about the era or the economy: those are resolved server-side by
 * `resolveMergerAuthority` and the command-economy gate.
 */
export function isMergerAuthoritySeat(countryId: string, positionId: string): boolean {
  return MERGER_AUTHORITY_SEAT_BY_COUNTRY[countryId as CountryId] === positionId;
}

/**
 * Combined post-merger share of a national industry, in percent, at or above
 * which the deal is referred for review. Index = enacted antitrust level.
 *
 * Level 0 is `null`, not 100: at "No Enforcement" there is no authority to
 * refer to, so the feature is off rather than set to an unreachable bar.
 */
export const MERGER_REVIEW_THRESHOLD_PERCENT: readonly (number | null)[] = [
  null, // 0 — No Antitrust Enforcement
  75, // 1 — Case-by-Case Review / Monopolies Commission
  60, // 2 — Active Enforcement ("merger review before the fact")
  50, // 3 — Structural Enforcement
  40, // 4 — Open Markets Charter
];

/**
 * Margin above the trip threshold at which an UNDECIDED review auto-resolves
 * against the acquirer. Below `REMEDY_MARGIN` it clears; at or above
 * `BLOCK_MARGIN` it is blocked outright; in between it clears on condition of
 * divesting the overlapping industry.
 *
 * These bands only bind when nobody holds the seat, or the holder lets the
 * clock run out. A seated officeholder decides whatever they like.
 */
export const MERGER_REVIEW_REMEDY_MARGIN_PERCENT = 5;
export const MERGER_REVIEW_BLOCK_MARGIN_PERCENT = 15;

/** Turns an opened review stays pending before the bands above resolve it (24 hours). */
export const MERGER_REVIEW_TURNS = 24;

/** Turns after a remedied deal completes before the divestiture is overdue. */
export const MERGER_REMEDY_TURNS = 12;

/**
 * Per-turn fine while a divestiture is overdue, as a fraction of the acquirer's
 * ₳ revenue in the industry it was ordered to divest. Paid to the reviewing
 * country's treasury. An overdue acquirer also cannot open new acquisitions.
 */
export const MERGER_REMEDY_OVERDUE_FINE_RATE = 0.05;

/** Turns overdue between fine doublings (after the grace band). */
export const MERGER_REMEDY_OVERDUE_ESCALATION_TURNS = 12;

/** Cap on the escalating per-turn overdue divestiture fine rate. */
export const MERGER_REMEDY_OVERDUE_MAX_FINE_RATE = 0.3;

/**
 * Escalating per-turn fine rate for an overdue divestiture order:
 * 5% for turns 1-12 overdue, 10% for 13-24, 20% for 25-36, capped at 30%
 * thereafter so profitable monopolies cannot treat the order as a permanent
 * low flat tax.
 */
export function overdueDivestitureFineRate(turnsOverdue: number): number {
  if (!Number.isFinite(turnsOverdue) || turnsOverdue <= MERGER_REMEDY_OVERDUE_ESCALATION_TURNS) {
    return MERGER_REMEDY_OVERDUE_FINE_RATE;
  }
  const steps = Math.floor((turnsOverdue - 1) / MERGER_REMEDY_OVERDUE_ESCALATION_TURNS);
  return Math.min(
    MERGER_REMEDY_OVERDUE_MAX_FINE_RATE,
    MERGER_REMEDY_OVERDUE_FINE_RATE * 2 ** steps
  );
}

/** The decision an authority can hand down. */
export type MergerReviewDecision = "cleared" | "clearedWithRemedy" | "blocked";

/**
 * Whether a review in `currentStatus` can transition to `decision`.
 * Pending reviews accept any outcome; blocked reviews can be overturned to a
 * clearance by a seated authority, never by a deadline sweep.
 */
export function canDecideMergerReview(
  currentStatus: "pending" | MergerReviewDecision,
  decision: MergerReviewDecision,
  byAuthority: boolean
): boolean {
  if (currentStatus === "pending") return true;
  if (currentStatus === "blocked") return byAuthority && decision !== "blocked";
  return false;
}

/** Timeout auto-blocks can be re-referred on a fresh attempt; explicit authority blocks hold until overturned. */
export function canRefileBlockedMerger(review: {
  status: "pending" | MergerReviewDecision;
  resolvedBy?: "authority" | "deadline";
}): boolean {
  return review.status === "blocked" && review.resolvedBy === "deadline";
}

/**
 * Deterministic fallback when a review reaches its deadline undecided. Pure —
 * no RNG, so a player can read the bands off the card and predict it.
 */
export function autoResolveDecision(
  combinedSharePercent: number,
  thresholdPercent: number
): MergerReviewDecision {
  const margin = combinedSharePercent - thresholdPercent;
  if (margin >= MERGER_REVIEW_BLOCK_MARGIN_PERCENT) return "blocked";
  if (margin >= MERGER_REVIEW_REMEDY_MARGIN_PERCENT) return "clearedWithRemedy";
  return "cleared";
}

/** Trip threshold for an enacted level, or null when review is off. */
export function thresholdForLevel(level: number): number | null {
  if (!Number.isFinite(level)) return null;
  const clamped = Math.max(0, Math.min(4, Math.round(level)));
  return MERGER_REVIEW_THRESHOLD_PERCENT[clamped] ?? null;
}
