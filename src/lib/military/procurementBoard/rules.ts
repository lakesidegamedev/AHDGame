import type { UnitDomain } from "@/lib/db/types/militaryUnit";
import { EMPTY_ARSENAL_STOCK } from "@/lib/db/types/nationalArsenal";
import { GRADE_PRICE_SCALE, normalizeGrade } from "@/lib/military/defenceLotEconomics";
import { LEGACY_LOT_SCALE } from "@/lib/military/arsenal";
import { programmesFor, type BoardProgramme } from "./programmes";

/**
 * Rules for the defence requirements board.
 *
 * The ministry posts production against the shortfall between the arsenal it wants and
 * the arsenal it has. Nothing here reaches for the database, the clock or an rng: the turn
 * number and a seed string are the only sources of variation.
 *
 * A posting is not a second procurement model: it spends the same anchored price, window
 * quota and appropriation a tender does, and adds a delivery deadline plus the
 * `BOARD_PRICE_SHARE` discount an uncontested order pays.
 */

/** Open offers a country's board may hold at once. The list is meant to read long. */
export const BOARD_MAX_OPEN_PER_COUNTRY = 48;
/**
 * New offers posted in one turn, per country.
 *
 * A posting is a small order, so one turn writes many of them: the board is meant to read as
 * a market with work on it, not as one contract a quarter.
 */
export const BOARD_NEW_OFFERS_PER_TURN = 12;
/**
 * Turns an unsigned offer stays on the board. Turns are hourly, so this is half a day:
 * long enough for a player to find it after work, short enough that stale work clears.
 */
export const BOARD_OFFER_LIFETIME_TURNS = 12;
/**
 * Share of the annual defence line the ministry wants held as finished materiel.
 *
 * This is the RESERVE the board is buying toward. Twenty percent of one year's line is
 * roughly a third of the procurement notional across a year, so the board can never
 * demand more than the country can actually buy.
 */
export const BOARD_RESERVE_SHARE_OF_DEFENCE_LINE = 0.1;
/**
 * Lots a single posted order may ask for. Bounded orders keep the list long and shared.
 *
 * Authored as 6 when a unit needed about 4 lots. Scaled with the lot unit so an order still
 * buys the same amount of plant work now that a unit needs about 500 lots.
 */
export const BOARD_MAX_LOTS_PER_OFFER = Math.round(6 * LEGACY_LOT_SCALE);

/**
 * One posting in this many is sized for a small plant rather than a full tranche.
 *
 * A board of full-size orders is only work for a large plant. Cycling a share of the
 * postings through the cheapest platform in the arm, at a fraction of its nominal buy,
 * keeps small contracts on the list: work a supplier with one short line can fund and
 * finish before the deadline.
 */
export const BOARD_SMALL_ORDER_EVERY = 2;

/**
 * Ceiling on a small posting, in lots.
 *
 * A full lot is already a large sum, so the small band is measured in a few lots, not a
 * fraction of a tranche. Three lots keeps a posting in the hundreds of thousands to low
 * millions at the lot prices the board actually pays, which is work one short line can
 * fund and finish.
 */
export const BOARD_SMALL_ORDER_MAX_LOTS = 3;

/**
 * Board orders one corporation may hold at once.
 *
 * The posting caps say what the ministry puts up, not who takes it. Without a per-supplier
 * ceiling, a contractor with several plants can sign most of a turn's postings before anyone
 * else sees them, and the board stops being a market.
 */
export const BOARD_MAX_LIVE_ORDERS_PER_CORPORATION = 6;

/** Standard or rush. A rush order is the supplier's trade: more money, less time. */
export type BoardUrgency = "standard" | "urgent";

/** A rush order pays this multiple of the posted lot price. */
export const BOARD_URGENT_PRICE_MULTIPLIER = 1.5;

/** Turns of slack on a rush order: enough to build, not enough to sit on. */
export const BOARD_URGENT_SLACK_TURNS = 6;

/**
 * How far under its target an arm has to be before the ministry rushes its orders.
 *
 * Routine buying keeps the board busy; an arm at half its reserve or worse is the case
 * worth paying a premium to close, which is what makes the premium mean something.
 */
export const BOARD_URGENT_SHORTFALL_SHARE = 0.5;
/**
 * Turns of slack added to every deadline on top of the requested build rate.
 *
 * A turn is an hour, so this is a day. A deadline that lands hours after signing is not a
 * deadline a plant can plan a run around, and it made late fees fire on good suppliers.
 */
export const BOARD_DEADLINE_SLACK_TURNS = 24;
/**
 * Lots per turn the ministry plans a supplier's line at when it sets a deadline.
 *
 * Authored as 2 at the old lot size; scaled so a deadline still allows the same number of
 * turns to build an order, rather than turning every order late overnight.
 */
export const BOARD_PLANNED_LOTS_PER_TURN = Math.round(2 * LEGACY_LOT_SCALE);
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
 * Share of a country's spendable money one posted lot may cost.
 *
 * The board prices against money that exists rather than against GDP: corporate cash,
 * player wallets and a share of listed value. A lot is therefore always a slice of a
 * balance sheet the world actually has, in any era and at any nominal price level.
 */
export const BOARD_LOT_SHARE_OF_WEALTH = 0.0025;

/** Listed value is wealth, not cash, so only this share of it backs a lot's price. */
export const BOARD_MARKET_CAP_WEIGHT = 0.25;

/**
 * Ceiling on the reserve target, in lots.
 *
 * A cheap lot buys many lots, and the board posts a bounded number a turn. Without this
 * the target could demand more work than the list can ever hold, leaving the army short
 * forever through arithmetic rather than neglect.
 *
 * Authored as 120 at the old lot size, which was a money ceiling; scaling it with the lot
 * unit keeps that money ceiling rather than silently capping the reserve below one unit.
 */
export const BOARD_MAX_TARGET_LOTS = Math.round(120 * LEGACY_LOT_SCALE);

/**
 * Share of the anchored TENDER price a posted requirement pays.
 *
 * A posting is a standing, uncontested order: the ministry names the platform, the quantity
 * and the date, so a supplier skips the bid. The board charges that convenience back at a
 * third of the anchor, which is what makes one lot fundable from a normal balance sheet.
 *
 * Money figures (the reserve target, the procurement window) convert to lots at
 * `boardBasePrice`, not the tender anchor, or the board sizes against a price it never pays.
 */
export const BOARD_PRICE_SHARE = 1 / 3;

/**
 * Floor on the money-scaled base price, as a share of the anchored board price.
 *
 * The money data is not always complete: a world with wallet cash but no money-supply
 * snapshot prices a lot off one wallet, which would make materiel nearly free. The floor
 * keeps a posting a real purchase in that case, while still letting a poor world post cheap
 * lots down to this share of the anchor.
 */
export const BOARD_MIN_LIQUIDITY_PRICE_SHARE = 0.25;

/** The money a posting can be sized against, in one country's own currency. */
export interface BoardLiquidity {
  /** Liquid capital held by the country's corporations. */
  corporateCash: number;
  /** Cash in players' wallets. */
  playerCash: number;
  /** Listed market capitalisation. */
  marketCap: number;
}

/** What one lot may cost, given the money and listed value the country holds. */
export function boardLiquidityPrice(liquidity: BoardLiquidity | null | undefined): number {
  if (!liquidity) return 0;
  const spendable =
    Math.max(0, liquidity.corporateCash) +
    Math.max(0, liquidity.playerCash) +
    Math.max(0, liquidity.marketCap) * BOARD_MARKET_CAP_WEIGHT;
  if (!(spendable > 0) || !Number.isFinite(spendable)) return 0;
  return Math.max(1, Math.round(spendable * BOARD_LOT_SHARE_OF_WEALTH));
}

/**
 * The base price a posting quotes per lot, before a programme's grade is applied.
 *
 * The anchored share is the ceiling and the country's own money is the other bound, so a
 * poor world posts cheap lots and a rich one posts dearer ones. The money bound has a floor
 * of its own: partial money data must not price materiel at whatever one wallet happens to
 * hold. Absent money data leaves the anchored share as the only honest quote.
 */
export function boardBasePrice(tenderPrice: number, liquidity?: BoardLiquidity | null): number {
  if (!(tenderPrice > 0) || !Number.isFinite(tenderPrice)) return 0;
  const anchored = Math.max(1, Math.round(tenderPrice * BOARD_PRICE_SHARE));
  const affordable = boardLiquidityPrice(liquidity);
  if (!(affordable > 0)) return anchored;
  const floor = Math.max(1, Math.round(anchored * BOARD_MIN_LIQUIDITY_PRICE_SHARE));
  return Math.min(anchored, Math.max(floor, affordable));
}

/** What one lot of a programme is posted at: the board base price, scaled by grade. */
export function boardLotPrice(
  tenderPrice: number,
  grade: number,
  liquidity?: BoardLiquidity | null,
  urgency: BoardUrgency = "standard"
): number {
  const base = boardBasePrice(tenderPrice, liquidity);
  if (!(base > 0)) return 1;
  const premium = urgency === "urgent" ? BOARD_URGENT_PRICE_MULTIPLIER : 1;
  return Math.max(1, Math.round(base * premium * GRADE_PRICE_SCALE[normalizeGrade(grade)]));
}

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

export type BoardBasis = "deficit" | "reserve" | "modernisation" | "manual";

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
  /** Rush orders pay more and are due sooner. */
  urgency: BoardUrgency;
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
  const lots = Math.floor((defenceLine * BOARD_RESERVE_SHARE_OF_DEFENCE_LINE) / pricePerLot);
  if (!Number.isFinite(lots)) return BOARD_MAX_TARGET_LOTS;
  return Math.max(0, Math.min(BOARD_MAX_TARGET_LOTS, lots));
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
export function offerWindowTurns(lots: number, urgency: BoardUrgency = "standard"): number {
  const build = Math.ceil(Math.max(1, lots) / BOARD_PLANNED_LOTS_PER_TURN);
  const slack = urgency === "urgent" ? BOARD_URGENT_SLACK_TURNS : BOARD_DEADLINE_SLACK_TURNS;
  return Math.max(10, build + slack);
}

/** Turn a contract falls due. */
export function offerDueTurn(signedTurn: number, windowTurns: number): number {
  return Math.max(1, Math.floor(signedTurn)) + Math.max(1, Math.floor(windowTurns));
}

/**
 * Whole turns a posting has left to be signed, counting the turn in progress.
 *
 * Expiry is exclusive: the sweep withdraws an offer once `expiresTurn` has been reached, so
 * an offer expiring on turn 20 is still signable on turn 19 and that is one turn left. Never
 * negative, because a page rendered against a board the sweep has not caught up with yet
 * should read zero rather than a countdown that has run backwards.
 */
export function offerTurnsLeft(expiresTurn: number, turn: number): number {
  return Math.max(0, Math.floor(expiresTurn) - Math.floor(turn));
}

/**
 * Board orders a corporation may still sign, given what it already holds.
 *
 * Counted over live contracts, not postings: a signed posting leaves the board, so the thing
 * one supplier can corner is the work, and that is what this bounds.
 */
export function boardOrderRoom(
  liveOrders: number,
  cap = BOARD_MAX_LIVE_ORDERS_PER_CORPORATION
): number {
  return Math.max(0, Math.floor(cap) - Math.max(0, Math.floor(liveOrders)));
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
 * buys thirty small orders instead of one that eats the whole window. Every third posting
 * is sized for a small plant: the cheapest platform in the arm, a fraction of its nominal
 * buy, so work exists below the full-tranche contracts.
 */
export function generateBoardOffers(input: {
  countryId: string;
  turn: number;
  year: number;
  eraMaxGrade: number;
  /** Anchored TENDER price of a base-grade lot; a posting quotes a share of it. */
  anchorPrice: number;
  /** What the country's money can back; absent prices off the anchored share alone. */
  liquidity?: BoardLiquidity | null;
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

  // Sized at what a posting actually pays, so a cheaper lot means a deeper reserve target
  // in lots rather than a board that thinks it is already full.
  const target = perDomainTarget(
    arsenalTargetLots(input.defenceLine, boardBasePrice(input.anchorPrice, input.liquidity))
  );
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
    // Every other posting is a small order. It takes the cheapest platforms in the arm
    // first, newest and best grade among them, so a small plant is offered a modern
    // patrol boat or truck company rather than a carrier refit or a museum piece, and the
    // posting is sized down to match.
    const small = i % BOARD_SMALL_ORDER_EVERY === BOARD_SMALL_ORDER_EVERY - 1;
    const candidates = small
      ? [...pool]
          .sort((a, b) => a.lots - b.lots || b.grade - a.grade || b.fromYear - a.fromYear)
          .slice(0, Math.min(3, pool.length))
      : pool;
    const programme: BoardProgramme = candidates[seed % candidates.length];
    // An arm badly under its reserve is worth rushing; a routine shortfall is not.
    const urgency: BoardUrgency =
      req.basis === "deficit" &&
      req.deficitLots >= Math.max(1, Math.ceil(target * BOARD_URGENT_SHORTFALL_SHARE))
        ? "urgent"
        : "standard";

    // A deficit order sizes itself from the shortfall; a modernisation order is a full
    // re-equipment tranche, because the store is already full of the old kit.
    const wanted = small
      ? 1 + (seed % BOARD_SMALL_ORDER_MAX_LOTS)
      : req.basis === "deficit"
        ? Math.max(1, Math.ceil(req.deficitLots / 3))
        : Math.max(1, Math.ceil(programme.lots / 4));
    const ceiling = small
      ? Math.min(BOARD_MAX_LOTS_PER_OFFER, BOARD_SMALL_ORDER_MAX_LOTS)
      : BOARD_MAX_LOTS_PER_OFFER;
    const lots = Math.max(1, Math.min(wanted, ceiling, programme.lots, lotsLeft));
    lotsLeft -= lots;

    drafts.push({
      programmeId: programme.id,
      name: programme.name,
      component: programme.domain,
      // A programme's grade is a ceiling the ministry will accept, never a price premium:
      // the price below is the same anchored figure a tender is awarded at.
      grade: programme.grade,
      lots,
      // Priced off the same anchor and grade scale as a tender, less the board's share: the
      // order is uncontested, and that convenience is what the discount pays for.
      pricePerLot: boardLotPrice(input.anchorPrice, programme.grade, input.liquidity, urgency),
      windowTurns: offerWindowTurns(lots, urgency),
      minStanding: minStandingForGrade(programme.grade),
      basis: req.basis,
      urgency,
      note: programme.note,
    });
  }
  return drafts;
}

export interface DeliveryForecast {
  /** Turn the order finishes at the plant's current output; null when it never will. */
  projectedTurn: number | null;
  /** Whole turns past the deadline at that projection. */
  lateTurns: number;
  /** What the late fee would be at that projection, in local currency. */
  lateFee: number;
}

/**
 * When a signed order will finish at the plant's current output, and what missing the
 * deadline would cost.
 *
 * A projection, not a promise: it names the turn rather than a verdict, so a supplier can
 * see the deadline approaching while there is still time to add a production line. Banked
 * sub-lot output counts as a turn of progress because it ships on the next delivery turn
 * whatever the rate. With no rate the order never finishes, and no fee is quoted here;
 * if the plant switched away from the contracted item, late fees accrue directly each turn
 * once past the deadline.
 */
export function deliveryForecast(input: {
  lotsOrdered: number;
  lotsDelivered: number;
  /** Lots the plant would ship next turn at its current lines and output. */
  lotsPerTurn: number;
  /** Fractional lots already built and waiting, from `deliveryCarry`. */
  carry?: number;
  currentTurn: number;
  dueTurn?: number | null;
  pricePerLot: number;
}): DeliveryForecast {
  const remaining = Math.max(0, Math.floor(input.lotsOrdered) - Math.floor(input.lotsDelivered));
  if (remaining <= 0)
    return { projectedTurn: Math.floor(input.currentTurn), lateTurns: 0, lateFee: 0 };

  const rate = Math.max(0, input.lotsPerTurn);
  if (!(rate > 0)) return { projectedTurn: null, lateTurns: 0, lateFee: 0 };

  const banked = Math.max(0, input.carry ?? 0);
  const turns = remaining <= banked ? 1 : Math.ceil((remaining - banked) / rate);
  const projectedTurn = Math.floor(input.currentTurn) + turns;
  const due =
    input.dueTurn != null && Number.isFinite(input.dueTurn) ? Math.floor(input.dueTurn) : null;
  const late = due == null ? 0 : Math.max(0, projectedTurn - due);
  return {
    projectedTurn,
    lateTurns: late,
    lateFee: due == null ? 0 : boardLateFee(input.lotsOrdered * input.pricePerLot, late),
  };
}

export type ManualPostingRefusal = "price" | "full" | "quota" | "no-programme";

/**
 * A requirement the minister posts by hand, on top of the automatic shortfall.
 *
 * Same price, window and standing rule as an automatic posting: a manual order is an
 * instruction to buy, not a better deal. It stays inside the open-posting and window caps,
 * so a minister can top the board up but never oblige more than the appropriation could
 * pay for. Lots above the per-offer ceiling are clamped rather than refused: the ministry
 * wanted materiel, and a smaller order still delivers some of it.
 */
export function manualBoardOffer(input: {
  component: UnitDomain;
  lots: number;
  year: number;
  eraMaxGrade: number;
  /** Anchored TENDER price of a base-grade lot; a posting quotes a share of it. */
  anchorPrice: number;
  /** What the country's money can back; absent prices off the anchored share alone. */
  liquidity?: BoardLiquidity | null;
  /** A minister can pay for speed; the order is due sooner for it. */
  urgent?: boolean;
  openCount: number;
  /** Lots already requested by offers still open, so the quota is not over-posted. */
  outstandingLots: number;
  /** Total lots the current window may oblige. */
  windowLots: number;
}): { ok: true; draft: BoardOfferDraft } | { ok: false; reason: ManualPostingRefusal } {
  if (!(input.anchorPrice > 0)) return { ok: false, reason: "price" };
  if (input.openCount >= BOARD_MAX_OPEN_PER_COUNTRY) return { ok: false, reason: "full" };

  const pool = programmesFor(input.year, input.component, input.eraMaxGrade);
  if (pool.length === 0) return { ok: false, reason: "no-programme" };
  // The best the era offers, largest nominal buy as the tie-break: a minister asking for
  // "more tanks" means the current front-line platform, not whichever one sorted first.
  const programme = [...pool].sort((a, b) => b.grade - a.grade || b.lots - a.lots)[0];

  const lots = Math.max(
    1,
    Math.min(Math.floor(input.lots), BOARD_MAX_LOTS_PER_OFFER, programme.lots)
  );
  if (Math.max(0, input.outstandingLots) + lots > Math.max(0, input.windowLots)) {
    return { ok: false, reason: "quota" };
  }

  const urgency: BoardUrgency = input.urgent ? "urgent" : "standard";
  return {
    ok: true,
    draft: {
      programmeId: programme.id,
      name: programme.name,
      component: programme.domain,
      grade: programme.grade,
      lots,
      pricePerLot: boardLotPrice(input.anchorPrice, programme.grade, input.liquidity, urgency),
      windowTurns: offerWindowTurns(lots, urgency),
      minStanding: minStandingForGrade(programme.grade),
      basis: "manual",
      urgency,
      note: programme.note,
    },
  };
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
