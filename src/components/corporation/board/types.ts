import { BOARD_OBSERVER_THRESHOLD_PCT } from "@/lib/corporations/board/expandedRules";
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
  forVotes?: number;
  againstVotes?: number;
  totalVotes?: number;
  openedTurn?: number | null;
  resolvesTurn?: number | null;
  candidates: Array<{
    characterId: string;
    name: string;
    shares: number;
    votes?: number;
    opposedVotes?: number;
    netVotes?: number;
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
  shareholderAlignment?: number;
  shareholderSatisfaction?: number;
}

interface BoardCommittee {
  committee?: "audit" | "compensation" | "nomination" | "executive";
  type?: "audit" | "compensation" | "nomination" | "executive";
  chairSeat: number;
  memberSeats: number[];
}

export interface BoardRemovalVote {
  seat: number;
  openedTurn: number;
  openedByName?: string | null;
  openedBySeat?: number | null;
  resolvesTurn: number;
  yesShares: number;
  noShares: number;
  totalCastShares: number;
  thresholdShares: number;
  myVote: "yes" | "no" | null;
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
  status: "pending" | "pending_class_consent" | "approved" | "rejected";
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  voteMinTurns?: number;
  superShareMultiplier?: number | null;
  targetBoardMode?: "none" | "simplified" | "full";
  targetCeoId?: string | null;
}

export interface BoardVotingStructureConsent {
  agendaId: string;
  targetMultiplier: number | null;
  targetClass: "common" | "weighted";
  openedTurn: number;
  resolvesTurn: number;
  yesShares: number;
  noShares: number;
  totalCast: number;
  passed: boolean;
  myVote: "yes" | "no" | null;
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
  shares?: number;
  /** Stored by createObserver as a 0..1 fraction of totalShares. */
  ownershipPct?: number;
  /** Legacy percentage (0..100) fallback if present. */
  sharesPct?: number;
  influence?: number;
  joinedTurn?: number;
  appointedTurn?: number;
}

export interface BoardData {
  boardMode?: "none" | "simplified" | "full";
  seatCount: number;
  board: BoardSeat[];
  upForElection: number[];
  openSeats?: number[];
  nextElectionTurn?: number | null;
  holders?: BoardElectionHolder[];
  candidates: BoardCandidate[];
  ballots?: BoardBallot[];
  myElectionVotes?: Record<string, string>;
  myElectionOppositions?: Record<string, string>;
  myResolutionVotes?: Record<string, "yes" | "no" | "abstain">;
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
  boardChairTermStartTurn?: number | null;
  boardChairTermEndTurn?: number | null;
  chairVoteTally?: Record<string, number>;
  myChairVote?: number | null;
  canVoteChair?: boolean;
  boardChairVoteOpenedTurn?: number | null;
  boardChairVoteResolvesTurn?: number | null;
  removalVote?: BoardRemovalVote | null;
  votingStructureConsent?: BoardVotingStructureConsent | null;
  superShareMultiplier?: number | null;
  removalCooldownUntilTurn?: number | null;
  removalCooldownTurnsRemaining?: number;
  canOpenRemovalVote?: boolean;
  boardReputation: number;
  boardScandals?: number;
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

type NormalizedAuditRisk = "low" | "medium" | "high" | "critical";

export function normalizeAuditRiskLevel(riskLevel: string): NormalizedAuditRisk {
  switch (riskLevel.toLowerCase()) {
    case "low":
      return "low";
    case "medium":
    case "moderate":
      return "medium";
    case "high":
      return "high";
    default:
      return "critical";
  }
}

export function auditRiskTextTone(riskLevel: string): string {
  const normalized = normalizeAuditRiskLevel(riskLevel);
  if (normalized === "low") return "text-success";
  if (normalized === "medium") return "text-warning";
  return "text-error";
}

// generateAuditFindings emits a clean placeholder sentence when nothing is flagged;
// exclude it so healthy boards show 0 findings rather than a false warning.
export function extractMaterialAuditFindings(findings: readonly string[]): string[] {
  return findings.filter((item) => {
    const trimmed = item.trim();
    return trimmed.length > 0 && !/^no material findings\b/i.test(trimmed);
  });
}

export function committeeKind(c: BoardCommittee): string {
  return c.committee ?? c.type ?? "";
}

export function observerOwnershipPct(obs: BoardObserver): number {
  if (typeof obs.ownershipPct === "number" && Number.isFinite(obs.ownershipPct)) {
    return obs.ownershipPct * 100;
  }
  if (typeof obs.sharesPct === "number" && Number.isFinite(obs.sharesPct)) {
    return obs.sharesPct;
  }
  return 0;
}

export function eligibleObserverHolders(
  holders: readonly BoardElectionHolder[],
  observers: readonly BoardObserver[],
  totalShares: number
): BoardElectionHolder[] {
  if (!(totalShares > 0)) return [];
  const appointed = new Set(observers.map((o) => o.characterId));
  return holders.filter(
    (h) =>
      h.kind === "character" &&
      !appointed.has(h.id) &&
      h.shares / totalShares >= BOARD_OBSERVER_THRESHOLD_PCT
  );
}

export function resolveRecommendedCeoSalary(
  rec: BoardData["ceoCompensationRecommendation"]
): number | null {
  const val = typeof rec === "number" ? rec : rec?.recommendedSalary;
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}
