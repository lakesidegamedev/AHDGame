/** Share of its programs a ministry still delivers while nobody holds its cabinet seat. */
export const VACANT_MINISTRY_CAPACITY_PERCENT = 95;

/**
 * Administrative capacity of a ministry, in percent. Acting ministers carry full
 * authority, and a seat this era does not have cannot be left empty.
 */
export function ministryCapacityPercent(input: {
  seatId: string;
  activeSeatIds: ReadonlySet<string>;
  heldSeatIds: ReadonlySet<string>;
}): number {
  return input.activeSeatIds.has(input.seatId) && !input.heldSeatIds.has(input.seatId)
    ? VACANT_MINISTRY_CAPACITY_PERCENT
    : 100;
}
