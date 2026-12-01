/** Portable inputs for the committee's interim chair choice. */
export interface InterimChairSeats {
  chairId: string | null;
  viceChairId: string | null;
  treasurerId: string | null;
  committeeIds: readonly string[];
  interimChairId: string | null;
}

/** Only committee members are eligible, and a treasurer cannot hold two offices. */
export function isEligibleInterimChair(party: InterimChairSeats, candidateId: string): boolean {
  return party.committeeIds.includes(candidateId) && party.treasurerId !== candidateId;
}

/** A marker ceases to be active if its holder has left the relevant seat. */
export function hasActiveInterimChair(party: InterimChairSeats): boolean {
  const id = party.interimChairId;
  return (
    id !== null && (party.chairId === id || (party.chairId === null && party.viceChairId === id))
  );
}
