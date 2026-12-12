/**
 * Which party's primary board to open on when a reader lands on a primary screen.
 *
 * The reader is often not the candidate: a campaign manager or a running mate has
 * no `isYou` row of their own, so defaulting on `isYou` alone falls through to the
 * first party in the payload and opens the rival party's board. Live, a Democratic
 * manager opened the Republican primary, with the Republican map legend and the
 * rival leading Florida.
 *
 * Follow the campaign the reader is on first (that is the campaign the screen is
 * about), then their own candidacy, then their own party, then the first party so
 * the board is never blank.
 */
export interface DefaultPartyCandidate {
  isYou?: boolean;
  campaignId?: string | null;
}

export interface DefaultPartyGroup {
  partyId: string;
  candidates: readonly DefaultPartyCandidate[];
}

export function pickDefaultPartyId(input: {
  byParty: readonly DefaultPartyGroup[];
  myCampaignId?: string | null;
  myPartyId?: string | null;
}): string | null {
  const { byParty, myCampaignId, myPartyId } = input;
  if (myCampaignId) {
    const viaCampaign = byParty.find((p) =>
      p.candidates.some((c) => c.campaignId === myCampaignId)
    );
    if (viaCampaign) return viaCampaign.partyId;
  }
  const viaCandidate = byParty.find((p) => p.candidates.some((c) => c.isYou));
  if (viaCandidate) return viaCandidate.partyId;
  if (myPartyId && byParty.some((p) => p.partyId === myPartyId)) return myPartyId;
  return byParty[0]?.partyId ?? null;
}
