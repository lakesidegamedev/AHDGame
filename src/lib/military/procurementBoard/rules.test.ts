import { describe, expect, it } from "vitest";
import {
  BOARD_MAX_LIVE_ORDERS_PER_CORPORATION,
  BOARD_MAX_LOTS_PER_OFFER,
  BOARD_MAX_OPEN_PER_COUNTRY,
  BOARD_MAX_READINESS_SUPPRESSION,
  BOARD_MAX_TARGET_LOTS,
  BOARD_MIN_LIQUIDITY_PRICE_SHARE,
  BOARD_NEW_OFFERS_PER_TURN,
  BOARD_SMALL_ORDER_EVERY,
  BOARD_SMALL_ORDER_MAX_LOTS,
  BOARD_URGENT_PRICE_MULTIPLIER,
  arsenalReadiness,
  arsenalTargetLots,
  boardOrderRoom,
  boardBasePrice,
  boardLateFee,
  boardLiquidityPrice,
  boardLotPrice,
  boardRequirements,
  deliveryForecast,
  emptyBoardArsenal,
  generateBoardOffers,
  lateTurns,
  manualBoardOffer,
  minStandingForGrade,
  offerDueTurn,
  offerTurnsLeft,
  offerWindowTurns,
  perDomainTarget,
  standingFrom,
  type BoardLiquidity,
} from "./rules";
import { programmesFor } from "./programmes";
import { LEGACY_LOT_SCALE } from "@/lib/military/arsenal";

const PRICE = 1_000_000;

function board(over: Partial<Parameters<typeof generateBoardOffers>[0]> = {}) {
  return generateBoardOffers({
    countryId: "US",
    turn: 10,
    year: 1965,
    eraMaxGrade: 3,
    anchorPrice: PRICE,
    defenceLine: 60_000_000,
    arsenal: emptyBoardArsenal(),
    openCount: 0,
    outstandingLots: 0,
    windowLots: 400,
    ...over,
  });
}

const stocked = (lots: number, grade: number) => ({
  stock: { ground: lots, air: lots, naval: lots, rocket: lots, space: lots, marine: lots },
  grade: { ground: grade, air: grade, naval: grade, rocket: grade, space: grade, marine: grade },
});

describe("arsenalReadiness", () => {
  it("costs nothing when the store meets the target with current kit", () => {
    const r = arsenalReadiness({ arsenal: stocked(10, 3), targetPerDomain: 10, eraMaxGrade: 3 });
    expect(r.suppression).toBe(0);
    expect(r.missingLots).toBe(0);
  });

  it("an empty store costs the whole suppression cap", () => {
    const r = arsenalReadiness({
      arsenal: emptyBoardArsenal(),
      targetPerDomain: 10,
      eraMaxGrade: 3,
    });
    expect(r.suppression).toBeCloseTo(BOARD_MAX_READINESS_SUPPRESSION, 6);
    expect(r.missingLots).toBe(60);
    expect(r.targetLots).toBe(60);
  });

  it("scales with how much of the target is missing", () => {
    const half = arsenalReadiness({
      arsenal: stocked(5, 3),
      targetPerDomain: 10,
      eraMaxGrade: 3,
    });
    const none = arsenalReadiness({
      arsenal: emptyBoardArsenal(),
      targetPerDomain: 10,
      eraMaxGrade: 3,
    });
    expect(half.suppression).toBeGreaterThan(0);
    expect(half.suppression).toBeLessThan(none.suppression);
    expect(half.suppression).toBeCloseTo(BOARD_MAX_READINESS_SUPPRESSION / 2, 6);
  });

  it("charges obsolete kit, but far less than an empty arm", () => {
    const obsolete = arsenalReadiness({
      arsenal: stocked(10, 0),
      targetPerDomain: 10,
      eraMaxGrade: 3,
    });
    expect(obsolete.suppression).toBeGreaterThan(0);
    expect(obsolete.suppression).toBeLessThan(BOARD_MAX_READINESS_SUPPRESSION / 2);
  });

  it("never suppresses when there is no reserve target to be short of", () => {
    const r = arsenalReadiness({
      arsenal: emptyBoardArsenal(),
      targetPerDomain: 0,
      eraMaxGrade: 3,
    });
    expect(r.suppression).toBe(0);
    expect(r.targetLots).toBe(0);
  });

  it("stays inside the cap even with impossible inputs", () => {
    const r = arsenalReadiness({
      arsenal: stocked(-5, -2),
      targetPerDomain: 10,
      eraMaxGrade: 99,
    });
    expect(r.suppression).toBeLessThanOrEqual(BOARD_MAX_READINESS_SUPPRESSION);
    expect(r.suppression).toBeGreaterThanOrEqual(0);
  });
});

describe("arsenalTargetLots", () => {
  it("scales the reserve target with the defence line and the lot price", () => {
    expect(arsenalTargetLots(0, PRICE)).toBe(0);
    expect(arsenalTargetLots(60_000_000, 0)).toBe(0);
    // 10% of a 60m line is 6m, which buys 6 lots at 1m each.
    expect(arsenalTargetLots(60_000_000, PRICE)).toBe(6);
    expect(perDomainTarget(6)).toBe(1);
  });
});

describe("money-scaled pricing", () => {
  const money = (over: Partial<BoardLiquidity> = {}): BoardLiquidity => ({
    corporateCash: 0,
    playerCash: 0,
    marketCap: 0,
    ...over,
  });

  it("sizes a lot from the money the country actually holds", () => {
    // 100m of corporate cash at a quarter of a percent is 250k a lot, still under
    // the 333k anchored share for this tender price.
    const price = boardBasePrice(PRICE, money({ corporateCash: 100_000_000 }));
    expect(price).toBe(250_000);
    expect(price).toBeLessThan(boardBasePrice(PRICE));
  });

  // Money-supply snapshots can be missing while wallets exist, and pricing a lot off one
  // wallet would make materiel nearly free. The money price is floored against the anchor.
  it("floors the money price when only wallet cash is known", () => {
    const liquidity = money({ playerCash: 4_000_000 });
    const anchored = boardBasePrice(PRICE);
    const floor = Math.round(anchored * BOARD_MIN_LIQUIDITY_PRICE_SHARE);

    expect(boardLiquidityPrice(liquidity)).toBeLessThan(floor);
    expect(boardBasePrice(PRICE, liquidity)).toBe(floor);
    expect(boardBasePrice(PRICE, liquidity)).toBeGreaterThanOrEqual(boardLiquidityPrice(liquidity));
    expect(boardBasePrice(PRICE, liquidity)).toBeLessThanOrEqual(anchored);
  });

  it("never quotes above the anchored share, however rich the country", () => {
    const rich = money({ corporateCash: 1e15, playerCash: 1e15, marketCap: 1e15 });
    expect(boardBasePrice(PRICE, rich)).toBe(boardBasePrice(PRICE));
  });

  it("falls back to the anchored share when there is no money data", () => {
    expect(boardLiquidityPrice(null)).toBe(0);
    expect(boardBasePrice(PRICE, null)).toBe(boardBasePrice(PRICE));
    expect(boardBasePrice(PRICE, money())).toBe(boardBasePrice(PRICE));
  });

  // Equity is paper wealth. Counting all of it would let a listed market raise the price of
  // materiel nobody could pay cash for.
  it("counts only a share of listed value", () => {
    expect(boardLiquidityPrice(money({ playerCash: 4_000_000 }))).toBe(10_000);
    expect(boardLiquidityPrice(money({ marketCap: 4_000_000 }))).toBe(2_500);
  });

  it("writes the whole turn at the money-scaled price", () => {
    const liquidity = money({ corporateCash: 100_000_000 });
    const offers = board({ liquidity });
    expect(offers).toHaveLength(BOARD_NEW_OFFERS_PER_TURN);
    for (const offer of offers) {
      expect(offer.pricePerLot).toBe(boardLotPrice(PRICE, offer.grade, liquidity, offer.urgency));
    }
  });

  it("caps the reserve target so a cheap lot cannot outgrow the board", () => {
    expect(arsenalTargetLots(60_000_000_000, 1)).toBe(BOARD_MAX_TARGET_LOTS);
  });
});

describe("boardOrderRoom", () => {
  it("counts down from the cap as a supplier holds work", () => {
    expect(boardOrderRoom(0)).toBe(BOARD_MAX_LIVE_ORDERS_PER_CORPORATION);
    expect(boardOrderRoom(4)).toBe(BOARD_MAX_LIVE_ORDERS_PER_CORPORATION - 4);
  });

  // One supplier holding the ceiling must be told no, not allowed to exceed it.
  it("never goes negative, however far over the cap the supplier is", () => {
    expect(boardOrderRoom(BOARD_MAX_LIVE_ORDERS_PER_CORPORATION)).toBe(0);
    expect(boardOrderRoom(BOARD_MAX_LIVE_ORDERS_PER_CORPORATION + 3)).toBe(0);
    expect(boardOrderRoom(-2)).toBe(BOARD_MAX_LIVE_ORDERS_PER_CORPORATION);
  });
});

describe("rush orders", () => {
  it("pay a premium for a shorter deadline", () => {
    const standard = boardLotPrice(PRICE, 2);
    const rush = boardLotPrice(PRICE, 2, null, "urgent");
    // Rounding happens on the multiplied price, so the ratio is a band, not an equality.
    expect(rush).toBeGreaterThan(standard);
    expect(rush / standard).toBeGreaterThan(BOARD_URGENT_PRICE_MULTIPLIER - 0.1);
    expect(rush / standard).toBeLessThan(BOARD_URGENT_PRICE_MULTIPLIER + 0.1);
    expect(offerWindowTurns(4, "urgent")).toBeLessThan(offerWindowTurns(4));
    expect(offerWindowTurns(4, "urgent")).toBeGreaterThanOrEqual(10);
  });

  // The premium has to mean something: only an arm badly under its reserve is worth rushing.
  it("are posted only for an arm at half its reserve or worse", () => {
    const deep = board({ defenceLine: 60_000_000 });
    // Three lots short of ten is a routine gap; the premium is for a real hole.
    const rolling = board({ arsenal: stocked(7, 3) });
    expect(deep.some((o) => o.urgency === "urgent")).toBe(true);
    expect(rolling.every((o) => o.urgency === "standard")).toBe(true);
  });

  it("quotes the rush price on the rush posting, not on the routine ones", () => {
    for (const offer of board()) {
      expect(offer.pricePerLot).toBe(boardLotPrice(PRICE, offer.grade, null, offer.urgency));
    }
  });
});

describe("boardRequirements", () => {
  it("lists a shortfall for every empty domain, largest first", () => {
    const reqs = boardRequirements({
      arsenal: emptyBoardArsenal(),
      targetPerDomain: 3,
      eraMaxGrade: 3,
    });
    expect(reqs).toHaveLength(6);
    expect(reqs.every((r) => r.deficitLots === 3 && r.basis === "deficit")).toBe(true);
  });

  it("keeps buying for a store that is full of obsolete kit", () => {
    const arsenal = emptyBoardArsenal();
    for (const domain of Object.keys(arsenal.stock) as Array<keyof typeof arsenal.stock>) {
      arsenal.stock[domain] = 5;
      arsenal.grade[domain] = 1;
    }
    const reqs = boardRequirements({ arsenal, targetPerDomain: 3, eraMaxGrade: 3 });
    expect(reqs).toHaveLength(6);
    expect(reqs.every((r) => r.basis === "modernisation" && r.deficitLots === 0)).toBe(true);
  });

  it("asks for a reserve tranche when the store is modern but thin", () => {
    const arsenal = emptyBoardArsenal();
    for (const domain of Object.keys(arsenal.stock) as Array<keyof typeof arsenal.stock>) {
      arsenal.stock[domain] = 3;
      arsenal.grade[domain] = 3;
    }
    const reqs = boardRequirements({ arsenal, targetPerDomain: 3, eraMaxGrade: 3 });
    expect(reqs).toHaveLength(6);
    expect(reqs.every((r) => r.basis === "reserve")).toBe(true);
  });

  it("posts nothing when the store is full and modern", () => {
    const arsenal = emptyBoardArsenal();
    for (const domain of Object.keys(arsenal.stock) as Array<keyof typeof arsenal.stock>) {
      arsenal.stock[domain] = 6;
      arsenal.grade[domain] = 3;
    }
    expect(boardRequirements({ arsenal, targetPerDomain: 3, eraMaxGrade: 3 })).toHaveLength(0);
  });
});

describe("generateBoardOffers", () => {
  it("posts new requirements against an empty arsenal", () => {
    const offers = board();
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.length).toBeLessThanOrEqual(BOARD_NEW_OFFERS_PER_TURN);
    for (const offer of offers) {
      expect(offer.lots).toBeGreaterThan(0);
      expect(offer.lots).toBeLessThanOrEqual(BOARD_MAX_LOTS_PER_OFFER);
      expect(offer.pricePerLot).toBeGreaterThan(0);
      expect(offer.windowTurns).toBeGreaterThanOrEqual(10);
    }
  });

  // A posting is uncontested volume, so it pays a share of the tender anchor. Without the
  // discount one lot cost more than a corporation could ever fund.
  it("quotes each lot below the tender anchor it is sized from", () => {
    const offers = board();
    expect(offers.length).toBeGreaterThan(0);
    for (const offer of offers) {
      expect(offer.pricePerLot).toBe(boardLotPrice(PRICE, offer.grade, null, offer.urgency));
    }
  });

  // The other half of the brief: the board is a market, not one contract a quarter, so a
  // single turn writes enough small orders to be worth reading.
  it("writes a full turn of postings at the discounted price", () => {
    const offers = board();
    expect(offers).toHaveLength(BOARD_NEW_OFFERS_PER_TURN);
    expect(offers.reduce((sum, o) => sum + o.lots, 0)).toBeGreaterThanOrEqual(
      BOARD_NEW_OFFERS_PER_TURN
    );
  });

  it("is deterministic for a country and turn", () => {
    expect(board()).toEqual(board());
    expect(board({ countryId: "UK" })).not.toEqual(board());
  });

  it("respects the window the country can actually pay for", () => {
    const offers = board({ windowLots: 3 });
    const total = offers.reduce((sum, o) => sum + o.lots, 0);
    expect(total).toBeLessThanOrEqual(3);
  });

  it("does not overfill a board that is already long", () => {
    expect(board({ openCount: BOARD_MAX_OPEN_PER_COUNTRY })).toEqual([]);
    expect(board({ openCount: BOARD_MAX_OPEN_PER_COUNTRY - 2 })).toHaveLength(2);
  });

  it("posts nothing when the country has no budget or no price", () => {
    expect(board({ defenceLine: 0 })).toEqual([]);
    expect(board({ anchorPrice: 0 })).toEqual([]);
  });

  // A board of full-tranche orders is only work for a large plant. Every third posting is
  // sized short so a supplier with one line still has something it can sign and finish.
  it("keeps a share of the board small enough for a small plant", () => {
    const offers = board({ windowLots: 4_000 });
    const small = offers.filter((o) => o.lots <= BOARD_SMALL_ORDER_MAX_LOTS);
    expect(small.length).toBeGreaterThanOrEqual(
      Math.floor(offers.length / BOARD_SMALL_ORDER_EVERY)
    );
  });

  it("only offers programmes the world clock has reached", () => {
    const offers = board({ year: 1953, eraMaxGrade: 1 });
    const ids = offers.map((o) => o.programmeId);
    for (const id of ids) {
      const programme = programmesFor(1953, "ground", 1)
        .concat(programmesFor(1953, "air", 1))
        .concat(programmesFor(1953, "naval", 1))
        .concat(programmesFor(1953, "rocket", 1))
        .concat(programmesFor(1953, "marine", 1))
        .find((p) => p.id === id);
      if (programme) expect(programme.fromYear).toBeLessThanOrEqual(1953);
    }
  });
});

describe("deadlines", () => {
  it("allows more time for a larger order, never less than ten turns", () => {
    expect(offerWindowTurns(1)).toBeGreaterThanOrEqual(10);
    expect(offerWindowTurns(500)).toBeGreaterThan(offerWindowTurns(1));
    expect(offerDueTurn(20, 9)).toBe(29);
  });

  it("counts late turns from the deadline, floored at zero", () => {
    expect(lateTurns(30, 30)).toBe(0);
    expect(lateTurns(29, 30)).toBe(0);
    expect(lateTurns(33, 30)).toBe(3);
  });
});

describe("late fees", () => {
  it("charges a share of the order per late turn and caps the total", () => {
    expect(boardLateFee(1_000_000, 0)).toBe(0);
    expect(boardLateFee(1_000_000, 2)).toBe(40_000);
    // 2% a turn would exceed the 20% cap after ten turns.
    expect(boardLateFee(1_000_000, 40)).toBe(200_000);
  });
});

describe("supplier standing", () => {
  it("starts at full marks and falls with late deliveries", () => {
    expect(standingFrom({ onTime: 0, late: 0 })).toBe(100);
    expect(standingFrom({ onTime: 0, late: 1 })).toBe(80);
    expect(standingFrom({ onTime: 4, late: 2 })).toBe(64);
    expect(standingFrom({ onTime: 0, late: 9 })).toBe(0);
  });

  it("gates the best programmes behind a record", () => {
    expect(minStandingForGrade(1)).toBe(0);
    expect(minStandingForGrade(2)).toBe(40);
    expect(minStandingForGrade(3)).toBe(70);
  });
});

describe("delivery forecast", () => {
  const forecast = (over: Partial<Parameters<typeof deliveryForecast>[0]> = {}) =>
    deliveryForecast({
      lotsOrdered: 100,
      lotsDelivered: 40,
      lotsPerTurn: 5,
      carry: 0,
      currentTurn: 10,
      dueTurn: 20,
      pricePerLot: 1_000,
      ...over,
    });

  // 60 lots left at 5 a turn is 12 turns, so it lands on turn 22 against a turn 20 deadline.
  it("names the finish turn and prices the two turns it is late", () => {
    const f = forecast();
    expect(f.projectedTurn).toBe(22);
    expect(f.lateTurns).toBe(2);
    expect(f.lateFee).toBe(boardLateFee(100_000, 2));
  });

  // Output already banked ships on the next delivery turn, so it is a turn of progress.
  it("counts banked sub-lot output as progress", () => {
    expect(forecast({ carry: 5 }).projectedTurn).toBe(21);
    expect(forecast({ carry: 60 }).projectedTurn).toBe(11);
  });

  it("reports a finish inside the deadline with no fee", () => {
    const f = forecast({ dueTurn: 25 });
    expect(f.projectedTurn).toBe(22);
    expect(f.lateTurns).toBe(0);
    expect(f.lateFee).toBe(0);
  });

  // A fee is only settled at completion, so an order that never finishes owes nothing yet.
  it("refuses to project a finish for a plant with no output", () => {
    expect(forecast({ lotsPerTurn: 0 })).toEqual({
      projectedTurn: null,
      lateTurns: 0,
      lateFee: 0,
    });
  });

  it("still projects a finish when the order carries no deadline", () => {
    const f = forecast({ dueTurn: null });
    expect(f.projectedTurn).toBe(22);
    expect(f.lateTurns).toBe(0);
    expect(f.lateFee).toBe(0);
  });
});

describe("posting lifetime", () => {
  it("counts the turn in progress as one turn left", () => {
    expect(offerTurnsLeft(18, 10)).toBe(8);
    expect(offerTurnsLeft(18, 17)).toBe(1);
  });

  // The sweep withdraws an offer once its expiry turn is reached, so a page loaded after
  // that should read zero rather than a countdown running backwards.
  it("never counts backwards past the withdrawal turn", () => {
    expect(offerTurnsLeft(18, 18)).toBe(0);
    expect(offerTurnsLeft(18, 21)).toBe(0);
  });
});

describe("manual postings", () => {
  const manual = (over: Partial<Parameters<typeof manualBoardOffer>[0]> = {}) =>
    manualBoardOffer({
      component: "ground",
      lots: 3,
      year: 1965,
      eraMaxGrade: 3,
      anchorPrice: PRICE,
      openCount: 0,
      outstandingLots: 0,
      windowLots: 1_000,
      ...over,
    });

  it("buys the best platform in service at the board's discounted price", () => {
    const res = manual();
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const pool = programmesFor(1965, "ground", 3);
    const best = [...pool].sort((a, b) => b.grade - a.grade || b.lots - a.lots)[0];
    expect(res.draft.programmeId).toBe(best.id);
    expect(res.draft.basis).toBe("manual");
    expect(res.draft.pricePerLot).toBe(boardLotPrice(PRICE, best.grade));
    expect(res.draft.windowTurns).toBe(offerWindowTurns(3));
    expect(res.draft.minStanding).toBe(minStandingForGrade(best.grade));
  });

  // A larger order than the board would write itself is still capped small, so one
  // minister cannot eat the list.
  it("clamps an oversized order to the per-offer ceiling", () => {
    const res = manual({ lots: BOARD_MAX_LOTS_PER_OFFER + 1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const pool = programmesFor(1965, "ground", 3);
    const best = [...pool].sort((a, b) => b.grade - a.grade || b.lots - a.lots)[0];
    expect(res.draft.lots).toBe(Math.min(BOARD_MAX_LOTS_PER_OFFER, best.lots));
  });

  it("refuses a full board before it prices anything", () => {
    expect(manual({ openCount: BOARD_MAX_OPEN_PER_COUNTRY })).toEqual({
      ok: false,
      reason: "full",
    });
  });

  it("refuses an order the procurement window cannot oblige", () => {
    expect(manual({ outstandingLots: 999, windowLots: 1_000 })).toEqual({
      ok: false,
      reason: "quota",
    });
  });

  it("refuses an arm with no platform in service", () => {
    expect(manual({ year: 1900 })).toEqual({ ok: false, reason: "no-programme" });
  });
});

describe("small equipment programmes", () => {
  // Every arm needs its own cheap platform, or the small-order share still hands one arm a
  // capital ship and leaves it with nothing a small plant can build.
  it("gives every arm an inexpensive platform to order", () => {
    for (const domain of ["ground", "air", "naval", "rocket", "marine", "space"] as const) {
      const pool = programmesFor(1981, domain, 1);
      expect(pool.some((p) => p.lots <= Math.round(2 * LEGACY_LOT_SCALE))).toBe(true);
    }
  });

  // The small band sorts cheapest first, so without current kit it would buy 1950s trucks
  // in a 2027 world. Every arm needs a modern small platform for that tie-break to find.
  it("keeps a modern small platform in every arm", () => {
    for (const domain of ["ground", "air", "naval", "rocket", "marine", "space"] as const) {
      const pool = programmesFor(2027, domain, 2);
      expect(pool.some((p) => p.grade >= 2 && p.lots <= Math.round(2 * LEGACY_LOT_SCALE))).toBe(
        true
      );
    }
  });
});
