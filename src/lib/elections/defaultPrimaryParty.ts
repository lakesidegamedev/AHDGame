/** Pick the primary party board to open: the reader's active campaign first, then their own candidacy, then their party, then the first party. */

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
