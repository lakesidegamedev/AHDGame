import { FOMC_TERM_TURNS, type FomcSeat } from "@/lib/db/types/centralBank";

/** Turns before a sitting player governor or chair's term ends when renewal nominations open. */
export const FOMC_NOMINATION_WINDOW_TURNS = 48;

/** Grace turns a vacant committee seat waits before an autonomous caretaker NPP steps in. */
export const CARETAKER_VACANCY_GRACE_TURNS = 6;

/** Minimum gap (turns) kept between two seated members' expiry turns when staggering fresh terms. */
export const MIN_SEAT_STAGGER_GAP = 16;

const MIN_STAGGERED_TENURE_TURNS = Math.round(FOMC_TERM_TURNS * 0.5);

export type SeatNominationEligibility =
  | { allowed: true; mode: "vacant" | "caretaker" | "renewal" }
  | { allowed: false; opensAtTurn: number };

export type SeatInstallationSchedule = { defer: false } | { defer: true; effectiveTurn: number };

type SeatScheduleView = Pick<FomcSeat, "seatId" | "occupantType" | "termExpiresAtTurn">;

/**
 * Determine whether the executive may submit a nomination for a committee seat.
 * Vacant seats and caretaker NPP seats are always open so a technocrat never
 * blocks a player appointment. Sitting player seats open in their final year.
 */
export function canNominateForFomcSeat(
  seat: Pick<FomcSeat, "occupantType" | "termExpiresAtTurn">,
  currentTurn: number
): SeatNominationEligibility {
  if (seat.occupantType === "vacant" || seat.occupantType == null) {
    return { allowed: true, mode: "vacant" };
  }
  if (seat.occupantType === "npp") {
    return { allowed: true, mode: "caretaker" };
  }
  if (typeof seat.termExpiresAtTurn !== "number" || !Number.isFinite(seat.termExpiresAtTurn)) {
    return { allowed: true, mode: "renewal" };
  }
  const opensAtTurn = seat.termExpiresAtTurn - FOMC_NOMINATION_WINDOW_TURNS;
  if (currentTurn >= opensAtTurn) {
    return { allowed: true, mode: "renewal" };
  }
  return { allowed: false, opensAtTurn };
}

/**
 * A confirmed nominee taking over from a sitting player before their term ends
 * queues until term expiry rather than evicting the incumbent mid-term. Vacant
 * and caretaker NPP seats install immediately.
 */
export function shouldDeferSeatInstallation(
  seat: Pick<FomcSeat, "occupantType" | "termExpiresAtTurn">,
  currentTurn: number
): SeatInstallationSchedule {
  if (
    seat.occupantType === "player" &&
    typeof seat.termExpiresAtTurn === "number" &&
    Number.isFinite(seat.termExpiresAtTurn) &&
    currentTurn < seat.termExpiresAtTurn
  ) {
    return { defer: true, effectiveTurn: seat.termExpiresAtTurn };
  }
  return { defer: false };
}

/**
 * Whether a vacant committee seat should receive an automatic caretaker NPP.
 * Waits a short grace window after the seat was vacated so an active executive
 * can nominate directly, and never steps in while a nomination is pending.
 */
export function isSeatDueForCaretaker(
  seat: Pick<FomcSeat, "occupantType" | "appointedAtTurn">,
  currentTurn: number,
  hasPendingNomination: boolean
): boolean {
  if (seat.occupantType !== "vacant" || hasPendingNomination) return false;
  if (typeof seat.appointedAtTurn !== "number" || !Number.isFinite(seat.appointedAtTurn)) {
    return true;
  }
  return currentTurn - seat.appointedAtTurn >= CARETAKER_VACANCY_GRACE_TURNS;
}

function hasExpiryCollision(candidate: number, otherExpiries: readonly number[]): boolean {
  return otherExpiries.some((other) => Math.abs(candidate - other) < MIN_SEAT_STAGGER_GAP);
}

/**
 * Assign a staggered term expiry for an incoming committee member so filling
 * multiple seats on the same turn never causes simultaneous board expiry.
 *
 * Each seat index owns a canonical phase slot across the 192-turn cycle (matching
 * `seedFomcBoards`). Renewals preserve the seat's existing schedule by advancing
 * from `baseTermExpiry`, while vacancies align to the seat's next phase slot at
 * least half a term out and nudge away from any colliding seated expiry.
 */
export function computeStaggeredSeatExpiry(input: {
  seatId: string;
  board: readonly SeatScheduleView[];
  currentTurn: number;
  baseTermExpiry?: number | null;
}): number {
  const { seatId, board, currentTurn, baseTermExpiry } = input;
  const boardSize = board.length;
  const minExpiry = currentTurn + MIN_STAGGERED_TENURE_TURNS;

  if (boardSize <= 1) {
    const anchor =
      typeof baseTermExpiry === "number" &&
      Number.isFinite(baseTermExpiry) &&
      baseTermExpiry >= currentTurn
        ? baseTermExpiry
        : currentTurn;
    return anchor + FOMC_TERM_TURNS;
  }

  const foundIndex = board.findIndex((seat) => seat.seatId === seatId);
  const seatIndex = foundIndex >= 0 ? foundIndex : 0;
  const otherExpiries = board
    .filter(
      (seat) =>
        seat.seatId !== seatId &&
        seat.occupantType !== "vacant" &&
        typeof seat.termExpiresAtTurn === "number" &&
        Number.isFinite(seat.termExpiresAtTurn)
    )
    .map((seat) => seat.termExpiresAtTurn as number);

  let candidate: number;
  if (
    typeof baseTermExpiry === "number" &&
    Number.isFinite(baseTermExpiry) &&
    baseTermExpiry >= currentTurn
  ) {
    candidate = baseTermExpiry + FOMC_TERM_TURNS;
  } else {
    const phaseOffset = Math.max(1, Math.round(((seatIndex + 1) * FOMC_TERM_TURNS) / boardSize));
    const cycle = Math.ceil((minExpiry - phaseOffset) / FOMC_TERM_TURNS);
    candidate = cycle * FOMC_TERM_TURNS + phaseOffset;
  }

  if (!hasExpiryCollision(candidate, otherExpiries)) {
    return candidate;
  }

  const stride = Math.max(MIN_SEAT_STAGGER_GAP + 4, Math.round(FOMC_TERM_TURNS / boardSize));
  for (let step = 1; step <= boardSize * 2; step++) {
    const forward = candidate + step * stride;
    if (forward >= minExpiry && !hasExpiryCollision(forward, otherExpiries)) {
      return forward;
    }
    const backward = candidate - step * stride;
    if (backward >= minExpiry && !hasExpiryCollision(backward, otherExpiries)) {
      return backward;
    }
  }

  return candidate;
}
