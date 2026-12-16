import type { ObjectId } from "mongodb";

export interface BoardDirectorSeat {
  seat: number;
  directorCharacterId?: ObjectId | null;
  directorName?: string | null;
  termStartTurn: number;
  termEndTurn: number;
  votesReceived?: number;
  upForElection?: boolean;
  electionNoticeTurn?: number;
}

export interface BoardAgendaItem {
  id: string;
  type: string;
  title: string;
  description: string;
  proposedBy: string;
  proposedByName?: string | null;
  proposedBySeat?: number | null;
  proposedTurn: number;
  status: string;
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  rate?: number;
  superShareMultiplier?: number | null;
  targetCeoId?: string | null;
  resolvedTurn?: number;
  votes?: Record<string, "yes" | "no" | "abstain">;
}

export interface BoardObserver {
  characterId: string;
  name: string;
  shares: number;
  ownershipPct: number;
  influence: number;
  joinedTurn: number;
}

export interface BoardElectionCandidate {
  characterId: string;
  name: string;
  seat: number;
  shares: number;
}

export interface ShareholderProposal {
  id: string;
  title: string;
  description: string;
  category: string;
  proposerId: string;
  proposerName: string;
  proposedTurn: number;
  closesTurn: number;
  status: string;
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  snapshotTotalShares: number;
  binding: boolean;
  votes?: Record<string, { vote: "yes" | "no" | "abstain"; weight: number }>;
}

export interface BoardMeetingMinute {
  turn: number;
  attendees: number[];
  decisions: string[];
  quorumMet: boolean;
}

export interface VotingStructureConsent {
  agendaId: string;
  targetMultiplier: number | null;
  targetClass: "common" | "weighted";
  openedTurn: number;
  votes: Record<string, "yes" | "no">;
}
