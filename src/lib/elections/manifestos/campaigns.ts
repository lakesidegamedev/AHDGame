/** Per-country enrollment. Election scope and shared campaign identity are separate. */
const CAMPAIGNS: Readonly<
  Record<
    string,
    { electionTypes: readonly string[]; nationalSlate?: boolean; nationalCampaign?: boolean }
  >
> = {
  UK: { electionTypes: ["commons", "snap_commons"] },
  US: { electionTypes: ["president"], nationalCampaign: true },
  CA: {
    electionTypes: ["caCommons", "snap_caCommons"],
    nationalSlate: true,
    nationalCampaign: true,
  },
  DE: {
    electionTypes: ["bundestag", "snap_bundestag"],
    nationalSlate: true,
    nationalCampaign: true,
  },
  JP: {
    electionTypes: ["shugiin", "snap_shugiin"],
    nationalSlate: true,
    nationalCampaign: true,
  },
};

export function supportsManifestos(countryId: string): boolean {
  return Object.hasOwn(CAMPAIGNS, countryId);
}

export function manifestoElectionTypes(countryId: string): readonly string[] {
  return CAMPAIGNS[countryId]?.electionTypes ?? [];
}

export function usesNationalManifesto(countryId: string): boolean {
  return CAMPAIGNS[countryId]?.nationalSlate === true;
}

export function hasManifestoCampaign(countryId: string, electionType: string): boolean {
  return manifestoElectionTypes(countryId).includes(electionType);
}

export function usesPublicCampaignManifestos(countryId: string): boolean {
  return CAMPAIGNS[countryId]?.nationalCampaign === true;
}

export function nationalManifestoKey(
  countryId: string,
  election: { electionType: string; endTurn?: number; endTime?: Date | string }
): string | null {
  const endTime = election.endTime ? new Date(election.endTime).getTime() : NaN;
  const boundary = Number.isSafeInteger(election.endTurn)
    ? `turn:${election.endTurn}`
    : Number.isFinite(endTime)
      ? `time:${endTime}`
      : null;
  return boundary ? `national-manifesto:${countryId}:${election.electionType}:${boundary}` : null;
}
