import type { LastElectionPartySummary } from "@/lib/actions/prevElectionPartyShares";
import type { GranularPollPayload } from "@/lib/actions/granularPollPayload";

export type { LastElectionPartySummary };

export interface InRaceVoteShare {
  myVotes: number;
  opponentVotes: Record<string, number>;
}

export interface StoredPoll {
  takenAt: string;
  overallAppeal: number;
  totalEstimatedVoters: number;
  totalPotentialVoters: number;
  /** When poll was taken during an active general election: vote totals from group-level allocation */
  inRaceVoteShare?: InRaceVoteShare;
  /** The granular electorate breakdown: the poll itself. */
  granular: GranularPollPayload;
}

export interface OpponentSummary {
  candidateId: string;
  name: string;
  party: string;
  isNPP: boolean;
  economicPosition: number;
  socialPosition: number;
  favorability: number;
  politicalInfluence: number;
  overallAppeal: number;
  totalPotentialVoters: number;
  totalEstimatedVoters: number;
}

export interface ElectionContext {
  electionId: string;
  electionType: string;
  state: string;
  opponents: OpponentSummary[];
  lastElection?: LastElectionPartySummary | null;
}

export interface DemographicTurnoutEntry {
  key: string;
  label: string;
  statePct: number;
  turnoutRate: number;
  turnoutPop: number;
}

export interface DemographicTurnoutData {
  race: DemographicTurnoutEntry[];
  age: DemographicTurnoutEntry[];
  education: DemographicTurnoutEntry[];
  wealth: DemographicTurnoutEntry[];
}

export interface PollData {
  pollType: "small" | "large";
  homeState: string;
  stateName: string;
  statePopulation: number;
  character: {
    economicPosition: number;
    socialPosition: number;
    favorability: number;
    politicalInfluence: number;
    /** Party organization strength in home state (0–100). Undefined for independents. */
    partyOrg?: number;
  };
  fundCost: number;
  actionCost: number;
  /** Intellect-scaled ANCHOR fund cost per tier (display both cards from one quote each). */
  fundCostSmall: number;
  fundCostLarge: number;
  /** LOCAL campaign-currency twins at the frozen campaign rate: what POST debits. */
  fundCostLocal: number;
  priceAvailable?: boolean;
  fundCostSmallLocal: number;
  fundCostLargeLocal: number;
  /** Canonical flat AP cost per tier, from getPollActionCost (display both tier cards). */
  actionCostSmall: number;
  actionCostLarge: number;
  canAffordSmall: boolean;
  canAffordLarge: boolean;
  hasActionsSmall: boolean;
  hasActionsLarge: boolean;
  storedPoll: StoredPoll | null;
  electionContext: ElectionContext | null;
  currentRaceVotes?: InRaceVoteShare | null;
  demographicTurnout: DemographicTurnoutData | null;
  /** Display hex per party id for the player and each rival in the race. */
  partyColors?: Record<string, string>;
  /** The player's party id, the key into partyColors. */
  myParty?: string | null;
}
