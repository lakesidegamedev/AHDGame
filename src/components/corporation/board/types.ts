import type { useCorpMoney } from "../dense/DenseKit";

export interface BoardSeat {
  seat: number;
  directorCharacterId: string | null;
  directorName: string | null;
  termStartTurn: number;
  termEndTurn: number;
  votesReceived: number;
  upForElection: boolean;
  status: string;
  compensation: number;
}

interface BoardCandidate {
  characterId: string;
  name: string;
  shares: number;
  superShares: number;
  votingPower: number;
}

export interface BoardBallot {
  seat: number;
  totalVotes?: number;
  candidates: Array<{
    characterId: string;
    name: string;
    shares: number;
    votes?: number;
  }>;
}

export interface BoardElectionHolder {
  kind: string;
  id: string;
  name: string;
  shares: number;
  superShares: number;
  votingPower: number;
  ceoName?: string | null;
}

interface BoardEffectiveness {
  overallScore: number;
  attendance: number;
  decisionSpeed: number;
  shareholderAlignment: number;
}

interface BoardCommittee {
  type: "audit" | "compensation" | "nomination" | "executive";
  chairSeat: number;
  memberSeats: number[];
}

export interface BoardAgendaItem {
  id: string;
  type: string;
  title: string;
  description: string;
  proposedBy: string;
  proposedTurn: number;
  status: "pending" | "approved" | "rejected";
  yesVotes: number;
  noVotes: number;
  abstentions: number;
}

export interface ShareholderResolution {
  id: string;
  title: string;
  description: string;
  category: string;
  proposerId: string;
  proposerName: string;
  proposedTurn: number;
  closesTurn: number;
  status: "open" | "passed" | "failed" | "withdrawn";
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  binding: boolean;
}

interface BoardObserver {
  characterId: string;
  name: string;
  sharesPct: number;
  appointedTurn: number;
}

export interface BoardData {
  seatCount: number;
  board: BoardSeat[];
  upForElection: number[];
  openSeats?: number[];
  nextElectionTurn?: number | null;
  holders?: BoardElectionHolder[];
  candidates: BoardCandidate[];
  ballots?: BoardBallot[];
  nppVoteStats?: Record<string, number>;
  canVote?: boolean;
  currentTurn: number;
  totalVotingPower: number;
  effectiveness: BoardEffectiveness;
  committees: BoardCommittee[];
  dividendRecommendation: number;
  investmentThreshold: number;
  agenda: BoardAgendaItem[];
  boardChairSeat: number | null;
  boardReputation: number;
  governanceRating: string;
  boardDiversityScore: number;
  boardIndependenceScore: number;
  auditScore: number;
  auditRiskLevel: string;
  auditFindings: string[];
  ceoCompensation: number;
  ceoCompensationRecommendation: number | { recommendedSalary: number; reason?: string };
  doInsuranceCoverage: number;
  doInsuranceCost: number;
  poisonPillActive?: boolean;
  goldenParachuteEnabled?: boolean;
  observers: BoardObserver[];
  proposals: ShareholderResolution[];
  sharePriceInfluence: number;
  complianceScore: number;
  shareholderEngagement: number;
}

export type BoardMoney = ReturnType<typeof useCorpMoney>;

export const BOARD_INPUT_CLASS =
  "w-full rounded border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none";

export function resolveRecommendedCeoSalary(
  rec: BoardData["ceoCompensationRecommendation"]
): number | null {
  const val = typeof rec === "number" ? rec : rec?.recommendedSalary;
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}
