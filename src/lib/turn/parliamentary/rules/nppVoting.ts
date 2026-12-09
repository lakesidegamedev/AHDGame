/**
 * NPP votes on parliamentary government. chooseNppAppointmentVote and
 * chooseNppNoConfidenceVote follow a party whip before using the party line.
 */
type WhipDirection = "for" | "against";
type VoteChoice = "aye" | "nay";

export function chooseNppAppointmentVote(
  partyId: string | null | undefined,
  whip: WhipDirection | undefined,
  qualifyingPartyIds: ReadonlySet<string>,
  isConfidenceMotion?: boolean,
  abstentionPartyIds?: readonly string[] | null
): VoteChoice | null {
  if (!partyId) return null;
  if (whip) return whip === "for" ? "aye" : "nay";
  if (qualifyingPartyIds.has(partyId)) return "aye";
  if (isConfidenceMotion && !abstentionPartyIds?.includes(partyId)) return "nay";
  return null;
}

/** An aye backs the motion to remove the government, so governing parties vote nay. */
export function chooseNppNoConfidenceVote(
  partyId: string | null | undefined,
  whip: WhipDirection | undefined,
  governingPartyIds: ReadonlySet<string>
): VoteChoice | null {
  if (!partyId) return null;
  if (whip) return whip === "for" ? "aye" : "nay";
  return governingPartyIds.has(partyId) ? "nay" : "aye";
}
