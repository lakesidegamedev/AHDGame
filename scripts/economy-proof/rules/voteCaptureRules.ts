/**
 * What the game's primary and voting rules read. A few megabytes, so a forecast always
 * starts from the live game as it is now. Accounts and messages are not among it.
 */
export interface VoteTable {
  filter?: Record<string, unknown>;
  projection?: Record<string, 1>;
}

const ALL: VoteTable = {};
const person: VoteTable = {
  projection: {
    "policies.economic": 1,
    "policies.social": 1,
    homeState: 1,
    favorability: 1,
    politicalInfluence: 1,
    bucketApprovals: 1,
    userId: 1,
    targetedAds: 1,
    nationalInfluence: 1,
    partyInfluence: 1,
    infamy: 1,
    party: 1,
    countryId: 1,
  },
};

export const VOTE_TABLES: Record<string, VoteTable> = {
  bargainingCampaigns: {
    filter: { status: "dispute" },
    projection: { countryId: 1, status: 1, sectorIds: 1 },
  },
  bills: ALL,
  cabinetMembers: ALL,
  cabinetNominations: ALL,
  campaignFieldOffices: ALL,
  campaigns: ALL,
  characters: person,
  coalitions: ALL,
  congressionalDistricts: ALL,
  corporateSectors: {
    filter: { workers: { $gt: 0 } },
    projection: { countryId: 1, stateId: 1, workers: 1, unionization: 1 },
  },
  countryGameStates: ALL,
  countryModifiers: ALL,
  countryState: ALL,
  debateSessions: ALL,
  demographicDefaults: ALL,
  electedOfficials: ALL,
  electionCandidates: ALL,
  electionVoteTallies: { filter: { finalized: { $ne: true } } },
  elections: ALL,
  enactedLaws: ALL,
  executiveEndorsements: ALL,
  federalBudget: ALL,
  gameConfig: ALL,
  gameState: ALL,
  governmentApprovals: ALL,
  governmentFormations: ALL,
  impeachments: ALL,
  leaderLegacies: ALL,
  legislationTypes: { projection: { name: 1, policyOptions: 1 } },
  macroMetrics: ALL,
  macroMetricsHistory: { filter: { _id: { $type: "string" } } },
  manifestos: ALL,
  nppEndorsements: ALL,
  npps: person,
  parliamentaryGovernments: ALL,
  partyGroupFavorability: ALL,
  politicalParties: ALL,
  redistrictLedger: ALL,
  regionDemographics: ALL,
  stateApprovalHistory: ALL,
  stateBills: ALL,
  stateDemographicTurnout: ALL,
  stateDemographics: ALL,
  stateMetrics: ALL,
  statePartyOrg: ALL,
  statePolicies: ALL,
  stateRegistrationPool: ALL,
  states: ALL,
  unionEndorsements: ALL,
};

/** Written by the rules in the scratch copy and never read back from the live game. */
const ONLY_WRITTEN = new Set(["notifications", "system.profile"]);

/** Tables the rules asked for that the live game has and the copy left out. */
export function leftOut(read: readonly string[], live: readonly string[]): string[] {
  const has = new Set(live);
  return [...new Set(read)]
    .filter((name) => has.has(name) && !VOTE_TABLES[name] && !ONLY_WRITTEN.has(name))
    .sort();
}
