import { describe, expect, it } from "vitest";
import { FOMC_TERM_TURNS } from "@/lib/db/types/centralBank";
import {
  CARETAKER_VACANCY_GRACE_TURNS,
  FOMC_NOMINATION_WINDOW_TURNS,
  MIN_SEAT_STAGGER_GAP,
  canNominateForFomcSeat,
  computeStaggeredSeatExpiry,
  isSeatDueForCaretaker,
  shouldDeferSeatInstallation,
} from "./fomcSeatSchedule";

function makeBoard(count = 7) {
  return Array.from({ length: count }, (_, idx) => ({
    seatId: `seat-${idx + 1}`,
    occupantType: "vacant" as "vacant" | "player" | "npp",
    termExpiresAtTurn: null as number | null,
  }));
}

describe("canNominateForFomcSeat", () => {
  it("always allows nominating into vacant or caretaker NPP seats", () => {
    expect(
      canNominateForFomcSeat({ occupantType: "vacant", termExpiresAtTurn: null }, 500)
    ).toEqual({ allowed: true, mode: "vacant" });

    expect(canNominateForFomcSeat({ occupantType: "npp", termExpiresAtTurn: 700 }, 500)).toEqual({
      allowed: true,
      mode: "caretaker",
    });
  });

  it("opens sitting player seats for renewal within the pre-expiry window and blocks earlier", () => {
    expect(canNominateForFomcSeat({ occupantType: "player", termExpiresAtTurn: 600 }, 551)).toEqual(
      { allowed: false, opensAtTurn: 600 - FOMC_NOMINATION_WINDOW_TURNS }
    );

    expect(
      canNominateForFomcSeat(
        { occupantType: "player", termExpiresAtTurn: 600 },
        600 - FOMC_NOMINATION_WINDOW_TURNS
      )
    ).toEqual({ allowed: true, mode: "renewal" });
  });
});

describe("shouldDeferSeatInstallation", () => {
  it("defers installation when a sitting player still has time left on their term", () => {
    expect(
      shouldDeferSeatInstallation({ occupantType: "player", termExpiresAtTurn: 580 }, 560)
    ).toEqual({ defer: true, effectiveTurn: 580 });
  });

  it("installs immediately into vacant, caretaker NPP, or already-expired seats", () => {
    expect(
      shouldDeferSeatInstallation({ occupantType: "vacant", termExpiresAtTurn: null }, 560)
    ).toEqual({ defer: false });
    expect(
      shouldDeferSeatInstallation({ occupantType: "npp", termExpiresAtTurn: 700 }, 560)
    ).toEqual({ defer: false });
    expect(
      shouldDeferSeatInstallation({ occupantType: "player", termExpiresAtTurn: 560 }, 560)
    ).toEqual({ defer: false });
  });
});

describe("isSeatDueForCaretaker", () => {
  it("waits the grace window after vacancy and backs off while a nomination is pending", () => {
    expect(
      isSeatDueForCaretaker({ occupantType: "vacant", appointedAtTurn: 550 }, 555, false)
    ).toBe(false);
    expect(
      isSeatDueForCaretaker(
        { occupantType: "vacant", appointedAtTurn: 550 },
        550 + CARETAKER_VACANCY_GRACE_TURNS,
        false
      )
    ).toBe(true);
    expect(
      isSeatDueForCaretaker(
        { occupantType: "vacant", appointedAtTurn: 550 },
        550 + CARETAKER_VACANCY_GRACE_TURNS,
        true
      )
    ).toBe(false);
    expect(
      isSeatDueForCaretaker({ occupantType: "player", appointedAtTurn: 400 }, 560, false)
    ).toBe(false);
  });
});

describe("computeStaggeredSeatExpiry", () => {
  it("staggers all 7 seats across distinct turns when installed in the same turn", () => {
    const board = makeBoard(7);
    const expiries: number[] = [];

    for (const seat of board) {
      const expiry = computeStaggeredSeatExpiry({
        seatId: seat.seatId,
        board,
        currentTurn: 555,
      });
      seat.occupantType = "player";
      seat.termExpiresAtTurn = expiry;
      expiries.push(expiry);
    }

    const sorted = [...expiries].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(MIN_SEAT_STAGGER_GAP);
    }
    expect(sorted[0]).toBeGreaterThanOrEqual(555 + Math.round(FOMC_TERM_TURNS * 0.5));
  });

  it("avoids colliding with legacy seats that already occupy a phase slot", () => {
    const board = makeBoard(7);
    // Force seat-2 to collide with seat-3's natural slot.
    const naturalSeat3 = computeStaggeredSeatExpiry({
      seatId: "seat-3",
      board,
      currentTurn: 555,
    });
    board[1].occupantType = "player";
    board[1].termExpiresAtTurn = naturalSeat3;

    const assignedSeat3 = computeStaggeredSeatExpiry({
      seatId: "seat-3",
      board,
      currentTurn: 555,
    });
    expect(Math.abs(assignedSeat3 - naturalSeat3)).toBeGreaterThanOrEqual(MIN_SEAT_STAGGER_GAP);
  });

  it("preserves exact staggered cadence on pre-expiry renewal handoffs", () => {
    const board = makeBoard(7);
    board[0].occupantType = "player";
    board[0].termExpiresAtTurn = 600;
    const renewed = computeStaggeredSeatExpiry({
      seatId: "seat-1",
      board,
      currentTurn: 580,
      baseTermExpiry: 600,
    });
    expect(renewed).toBe(600 + FOMC_TERM_TURNS);
  });
});
