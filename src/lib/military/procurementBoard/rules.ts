import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import { EMPTY_ARSENAL_STOCK } from "@/lib/db/types/nationalArsenal";
import { GRADE_PRICE_SCALE } from "@/lib/military/defenceLotEconomics";
import { programmesFor, type BoardProgramme } from "./programmes";

/**
 * Rules for the defence requirements board.
 *
 * The ministry posts production against the shortfall between the arsenal it wants and
 * the arsenal it has. Nothing here reaches for the database, the clock or an rng: the turn
 * number and a seed string are the only sources of variation.
 *
 * The board is NOT a second pricing model. A posted lot carries the same anchored price a
 * tender is awarded at, under the same window quota and appropriation. What it adds is
 * timing: a posted order names a delivery deadline and charges for missing it.
 */

/** Open offers a country's board may hold at once. The list is meant to read long. */
export const BOARD_MAX_OPEN_PER_COUNTRY = 40;
/** New offers posted in one turn, per country. */
export const BOARD_NEW_OFFERS_PER_TURN = 5;
/** An unsigned offer is withdrawn after this many turns, so the board keeps moving. */
export const BOARD_OFFER_LIFETIME_TURNS = 8;
/**
 * Share of the annual defence line the ministry wants held as finished materiel.
 *
 * This is the RESERVE the board is buying toward. Twenty percent of one year's line is
 * roughly a third of the procurement notional across a year, so the board can never
 * demand more than the country can actually buy.
 */
export const BOARD_RESERVE_SHARE_OF_DEFENCE_LINE = 0.2;
/** Lots a single posted order may ask for. Small orders keep the list long and shared. */
export const BOARD_MAX_LOTS_PER_OFFER = 6;
/** Turns of slack added to every deadline on top of the requested build rate. */
export const BOARD_DEADLINE_SLACK_TURNS = 6;
/** Lots per turn the ministry plans a supplier's line at when it sets a deadline. */
export const BOARD_PLANNED_LOTS_PER_TURN = 2;
/** Late delivery costs this share of the order's value for each turn past the deadline. */
export const BOARD_LATE_FEE_PER_TURN = 0.02;
/** A late fee can never exceed this share of the order's value. */
export const BOARD_MAX_LATE_FEE_SHARE = 0.2;
/**
 * How far above the reserve target a store may sit before the board stops topping it up.
 *
 * The ministry buys headroom, not just sufficiency: a store exactly on target has no slack
 * for a war, which is what the reserve tranche is for.
 */
export const BOARD_RESERVE_HEADROOM = 1.5;

/**
 * Most of a formation's posture readiness an unmet reserve target can take away.
 *
 * Readiness feeds combat value, so this is a real army debuff and not a number on a page.
 * Capped well below a total collapse: a country that stops buying is weaker, never
 * defenceless, and one procurement push fully restores it.
 */
export const BOARD_MAX_READINESS_SUPPRESSION = 0.25;
/** Weight of obsolete kit in that suppression, against kit that is simply missing. */
export const BOARD_OBSOLETE_SUPPRESSION_WEIGHT = 0.2;

export type BoardBasis = "deficit" | "reserve" | "modernisation";

/** A posted order, before it is persisted. Pure data. */
export interface BoardOfferDraft {
  programmeId: string;
  name: string;
  component: UnitDomain;
  grade: 0 | 1 | 2 | 3;
  lots: number;
  pricePerLot: number;
  /** Turns from signing to the delivery deadline. */
  windowTurns: number;
  /** Supplier standing (0..100) required to sign. */
  minStanding: number;
  basis: BoardBasis;
  note: string;
}

/** The arsenal position a board is generated against. */
export interface BoardArsenal {
  stock: Record<UnitDomain, number>;
  grade: Record<UnitDomain, number>;
}

const DOMAINS: UnitDomain[] = ["ground", "air", "naval", "rocket", "space", "marine"];

/** Stable 32-bit string hash. Deterministic across hosts and versions. */
function hash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Total finished materiel, in lots, the ministry wants in store.
 *
 * Expressed in money and converted at the lot's own price, so the same rule sizes a
 * superpower's reserve and a small nation's without a per-country table.
 */
export function arsenalTargetLots(defenceLine: number, pricePerLot: number): number {
  if (!(defenceLine > 0) || !(pricePerLot > 0)) return 0;
  return Math.max(0, Math.floor((defenceLine * BOARD_RESERVE_SHARE_OF_DEFENCE_LINE) / pricePerLot));
}

/** The per-domain target, split evenly because the board buys across every arm. */
export function perDomainTarget(totalLots: number): number {
  return Math.max(0, Math.floor(Math.max(0, totalLots) / DOMAINS.length));
}

export interface DomainRequirement {
  domain: UnitDomain;
  /** Lots short of the reserve target. */
  deficitLots: number;
  /** Best grade in store for this domain, so the board can ask for better kit. */
  grade: number;
  basis: BoardBasis;
}

/**
 * Where the arsenal is short, and why the ministry would still buy if it is not.
 *
 * A domain under its reserve target is a straight `deficit`. One that has enough lots but
 * only obsolete ones is a `modernisation` buy: the store is full of kit the army no longer
 * wants, which is exactly when a real procurement office starts re-equipping rather than
 * stockpiling. An empty world with no target at all still generates nothing.
 */
export function boardRequirements(input: {
  arsenal: BoardArsenal;
  targetPerDomain: number;
  eraMaxGrade: number;
}): DomainRequirement[] {
  const out: DomainRequirement[] = [];
  for (const domain of DOMAINS) {
    const stock = Math.max(0, input.arsenal.stock?.[domain] ?? 0);
    const grade = Math.max(0, input.arsenal.grade?.[domain] ?? 0);
    const deficitLots = Math.max(0, input.targetPerDomain - stock);
    if (deficitLots > 0) {
      out.push({ domain, deficitLots, grade, basis: "deficit" });
      continue;
    }
    // Only a store that exists can be obsolete; an empty one is already a deficit.
    if (stock > 0 && grade + 1 <= input.eraMaxGrade && grade < input.eraMaxGrade) {
      out.push({ domain, deficitLots: 0, grade, basis: "modernisation" });
      continue;
    }
    // Enough kit, none of it obsolete, and still no slack: a reserve tranche. This is what
    // keeps a procurement office buying between crises instead of going dark.
    if (stock > 0 && stock < input.targetPerDomain * BOARD_RESERVE_HEADROOM) {
      out.push({ domain, deficitLots: 0, grade, basis: "reserve" });
    }
  }
  // Largest shortfall first, so a country with a desperate arm gets the first orders.
  return out.sort((a, b) => b.deficitLots - a.deficitLots);
}

/**
 * Turns a posted order allows, from the moment it is signed.
 *
 * Measured from SIGNING rather than posting: an offer that sat on the board for a week
 * must not hand its buyer a deadline they never had a chance to plan against.
 */
export function offerWindowTurns(lots: number): number {
  const build = Math.ceil(Math.max(1, lots) / BOARD_PLANNED_LOTS_PER_TURN);
  return Math.max(4, build + BOARD_DEADLINE_SLACK_TURNS);
}

/** Turn a contract falls due. */
export function offerDueTurn(signedTurn: number, windowTurns: number): number {
  return Math.max(1, Math.floor(signedTurn)) + Math.max(1, Math.floor(windowTurns));
}

/** Supplier standing required to sign a programme of this grade. */
export function minStandingForGrade(grade: number): number {
  if (grade >= 3) return 70;
  if (grade >= 2) return 40;
  return 0;
}

/** Turns a delivery was late, floored at zero. */
export function lateTurns(completedTurn: number, dueTurn: number): number {
  if (!Number.isFinite(completedTurn) || !Number.isFinite(dueTurn)) return 0;
  return Math.max(0, Math.floor(completedTurn) - Math.floor(dueTurn));
}

/**
 * What a late delivery costs, in local currency.
 *
 * A share of the order's value per late turn, capped well below the order's whole margin,
 * so a late delivery hurts without erasing the reason to have taken the work. The cap is
 * the second guard: a plant that never delivers is wound up through the contract's own
 * termination path, not by an unbounded invoice here.
 */
export function boardLateFee(value: number, late: number): number {
  if (!(value > 0) || late <= 0) return 0;
  const raw = value * BOARD_LATE_FEE_PER_TURN * late;
  return Math.max(0, Math.round(Math.min(raw, value * BOARD_MAX_LATE_FEE_SHARE)));
}

/**
 * A supplier's standing, 0..100, from its settled delivery record.
 *
 * Starts at 100 for a company with no late orders: the board is not a reputation system
 * players have to grind before they may participate. Each late completion costs 20 points,
 * and standing recovers by one point per on-time completion, so a single bad order is
 * survivable and a habit is not.
 */
export function standingFrom(input: { onTime: number; late: number }): number {
  const onTime = Math.max(0, Math.floor(input.onTime));
  const late = Math.max(0, Math.floor(input.late));
  if (onTime === 0 && late === 0) return 100;
  return Math.max(0, Math.min(100, 100 - late * 20 + onTime));
}

/**
 * Build one turn's new offers.
 *
 * The ceiling on outstanding lots is the country's own quarterly procurement quota, so a
 * board can never post more work than the appropriation could ever pay for. Offers are
 * sized from the shortfall and capped small, which is what keeps the list long: a country
 * buys thirty small orders instead of one that eats the whole window.
 */
export function generateBoardOffers(input: {
  countryId: string;
  turn: number;
  year: number;
  eraMaxGrade: number;
  /** Anchored price of a base-grade lot, before the programme's grade is applied. */
  anchorPrice: number;
  defenceLine: number;
  arsenal: BoardArsenal;
  openCount: number;
  /** Lots already requested by offers still open, so the quota is not over-posted. */
  outstandingLots: number;
  /** Total lots the current window may oblige. */
  windowLots: number;
}): BoardOfferDraft[] {
  const room = Math.min(
    BOARD_MAX_OPEN_PER_COUNTRY - Math.max(0, input.openCount),
    BOARD_NEW_OFFERS_PER_TURN
  );
  if (room <= 0 || !(input.anchorPrice > 0)) return [];

  const target = perDomainTarget(arsenalTargetLots(input.defenceLine, input.anchorPrice));
  if (target <= 0) return [];
  const requirements = boardRequirements({
    arsenal: input.arsenal,
    targetPerDomain: target,
    eraMaxGrade: input.eraMaxGrade,
  });
  if (requirements.length === 0) return [];

  let lotsLeft = Math.max(0, input.windowLots - Math.max(0, input.outstandingLots));
  if (lotsLeft <= 0) return [];

  const drafts: BoardOfferDraft[] = [];
  for (let i = 0; i < room && lotsLeft > 0; i++) {
    const req = requirements[i % requirements.length];
    const pool = programmesFor(input.year, req.domain, input.eraMaxGrade);
    if (pool.length === 0) continue;

    const seed = hash(`${input.countryId}:${input.turn}:${req.domain}:${i}`);
    const programme: BoardProgramme = pool[seed % pool.length];

    // A deficit order sizes itself from the shortfall; a modernisation order is a full
    // re-equipment tranche, because the store is already full of the old kit.
    const wanted =
      req.basis === "deficit"
        ? Math.max(1, Math.ceil(req.deficitLots / 3))
        : Math.max(1, Math.ceil(programme.lots / 4));
    const lots = Math.max(1, Math.min(wanted, BOARD_MAX_LOTS_PER_OFFER, programme.lots, lotsLeft));
    lotsLeft -= lots;

    drafts.push({
      programmeId: programme.id,
      name: programme.name,
      component: programme.domain,
      // A programme's grade is a ceiling the ministry will accept, never a price premium:
      // the price below is the same anchored figure a tender is awarded at.
      grade: programme.grade,
      lots,
      // Priced off the same anchor and grade scale as a tender, so a board order pays
      // exactly what the same lot would have been awarded for. There is no premium here.
      pricePerLot: Math.max(1, Math.round(input.anchorPrice * GRADE_PRICE_SCALE[programme.grade])),
      windowTurns: offerWindowTurns(lots),
      minStanding: minStandingForGrade(programme.grade),
      basis: req.basis,
      note: programme.note,
    });
  }
  return drafts;
}

/** What a country's shortfall costs its army, in readiness. */
export interface ArsenalReadiness {
  /** Share of the per-domain target the store is short, averaged across the arms. */
  missingRatio: number;
  /** How far the store's kit lags the era, averaged across the arms that hold any. */
  obsoleteRatio: number;
  missingLots: number;
  targetLots: number;
  /** 0..BOARD_MAX_READINESS_SUPPRESSION, applied to every formation's baseline. */
  suppression: number;
}

/**
 * How much of its readiness the army loses to an unmet reserve target.
 *
 * Needs the same inputs as `boardRequirements`, so the debuff and the postings that relieve
 * it can never drift: whatever the board is buying toward is exactly what the penalty is
 * measured against. A store at or above target with current kit costs nothing.
 */
export function arsenalReadiness(input: {
  arsenal: BoardArsenal;
  targetPerDomain: number;
  eraMaxGrade: number;
}): ArsenalReadiness {
  const target = Math.max(0, Math.floor(input.targetPerDomain));
  if (target <= 0) {
    return { missingRatio: 0, obsoleteRatio: 0, missingLots: 0, targetLots: 0, suppression: 0 };
  }

  const era = Math.max(0, input.eraMaxGrade);
  let missing = 0;
  let obsolete = 0;
  let stocked = 0;
  for (const domain of DOMAINS) {
    const stock = Math.max(0, input.arsenal.stock?.[domain] ?? 0);
    const grade = Math.max(0, input.arsenal.grade?.[domain] ?? 0);
    missing += 1 - Math.min(1, stock / target);
    if (stock > 0) {
      stocked++;
      if (era > 0) obsolete += Math.min(1, Math.max(0, (era - grade) / era));
    }
  }

  const missingRatio = missing / DOMAINS.length;
  const obsoleteRatio = stocked > 0 ? obsolete / stocked : 0;
  // Missing lots dominate: an empty arm cannot fight at all, while old kit still can, so
  // obsolescence is charged inside whatever room the shortfall leaves. An empty store is
  // therefore the full cap, never a fraction of it.
  const combined = Math.min(
    1,
    missingRatio + obsoleteRatio * BOARD_OBSOLETE_SUPPRESSION_WEIGHT * (1 - missingRatio)
  );
  return {
    missingRatio,
    obsoleteRatio,
    missingLots: Math.round(missingRatio * target * DOMAINS.length),
    targetLots: target * DOMAINS.length,
    suppression: Math.min(
      BOARD_MAX_READINESS_SUPPRESSION,
      Math.max(0, combined) * BOARD_MAX_READINESS_SUPPRESSION
    ),
  };
}

/** An empty arsenal record, for a country with no stored materiel. */
export function emptyBoardArsenal(): BoardArsenal {
  return { stock: { ...EMPTY_ARSENAL_STOCK }, grade: { ...EMPTY_ARSENAL_STOCK } };
}
