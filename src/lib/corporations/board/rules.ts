/**
 * Board of Directors rules core.
 *
 * Pure data in, plain data out. No DB, no clock, no randomness, no environment.
 * Randomness arrives as an injected rng, time arrives as the turn number.
 *
 * The Board of Directors system gives shareholders an active governance role:
 * shareholders elect directors, directors approve major corporate decisions,
 * and super-share holders carry extra voting weight in elections.
 */

/** Minimum number of board seats for any corporation. */
export const BOARD_MIN_SEATS = 3;

/** Maximum number of board seats for the largest corporations. */
export const BOARD_MAX_SEATS = 5;

/** Default director term length in turns. */
export const BOARD_TERM_TURNS = 144;

/** Board chair term length in turns: half a director term. */
export const BOARD_CHAIR_TERM_TURNS = BOARD_TERM_TURNS / 2;

/** Number of seats up for election per election cycle. */
export const BOARD_SEATS_PER_ELECTION = 2;

/** Director compensation per turn (base). */
export const BOARD_DIRECTOR_BASE_PAY = 500;

/** Board committee types. */
export type BoardCommittee = "audit" | "compensation" | "nomination" | "executive";

/** Board meeting agenda item types. */
export type BoardAgendaType =
  | "dividend_change"
  | "major_acquisition"
  | "major_sale"
  | "ceo_confidence"
  | "policy_change"
  | "spinoff"
  | "merger"
  | "board_mode_change";

/** Status of a board meeting agenda item. */
export type AgendaStatus = "pending" | "approved" | "rejected" | "tabled";

/** A board meeting agenda item. */
export interface BoardAgendaItem {
  id: string;
  type: BoardAgendaType;
  title: string;
  description: string;
  proposedBy: string; // character or corp id
  proposedTurn: number;
  status: AgendaStatus;
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  /** Director votes recorded so far: director characterId -> yes, no or abstain. */
  votes?: Record<string, string>;
  /** Proposed dividend rate (only for dividend_change items). */
  rate?: number;
  /** Bound CEO id (only for ceo_confidence items). */
  targetCeoId?: string | null;
  /** Target board governance mode (only for board_mode_change items). */
  targetBoardMode?: "none" | "simplified" | "full";
  resolvedTurn?: number;
}

/** Board committee assignment. */
export interface CommitteeAssignment {
  committee: BoardCommittee;
  chairSeat: number;
  memberSeats: number[];
}

/** Board effectiveness metrics. */
export interface BoardEffectiveness {
  attendance: number; // 0-100
  decisionSpeed: number; // 0-100
  shareholderSatisfaction: number; // 0-100
  overallScore: number; // 0-100
}

/**
 * Derive the number of board seats from total shares outstanding.
 * Larger corporations get larger boards.
 */
export function boardSeatCount(totalShares: number): number {
  if (!Number.isFinite(totalShares) || totalShares <= 0) return BOARD_MIN_SEATS;
  if (totalShares < 250_000) return BOARD_MIN_SEATS;
  return BOARD_MAX_SEATS;
}

/**
 * Build the initial empty board roster for a newly created corporation.
 * Pure data in, plain data out: seat count and the founding turn.
 */
export function initialBoardSeats(
  seatCount: number,
  foundingTurn: number
): Array<{
  seat: number;
  directorCharacterId: null;
  directorName: null;
  termStartTurn: number;
  termEndTurn: number;
  votesReceived: number;
  upForElection: boolean;
}> {
  return Array.from({ length: seatCount }, (_, i) => ({
    seat: i,
    directorCharacterId: null,
    directorName: null,
    termStartTurn: foundingTurn,
    termEndTurn: foundingTurn + BOARD_TERM_TURNS,
    votesReceived: 0,
    upForElection: false,
  }));
}

/**
 * Determine which seats are up for election this turn.
 * Seats whose termEndTurn <= currentTurn are up for re-election.
 */
export function seatsUpForElection(
  seats: Array<{ seat: number; termEndTurn: number }>,
  currentTurn: number
): number[] {
  return seats
    .filter((s) => s.termEndTurn <= currentTurn)
    .map((s) => s.seat)
    .sort((a, b) => a - b);
}

/**
 * Compute a candidate's voting power in a board election.
 * Super-share holders get extra weight.
 */
export function candidateElectionWeight(
  shares: number,
  superShares: number,
  superShareMultiplier: number
): number {
  const effectiveSuper = Math.max(0, Math.min(superShares, shares));
  const hasSuper = superShareMultiplier >= 2;
  if (!hasSuper) return shares;
  return shares + effectiveSuper * (superShareMultiplier - 1);
}

/** A chair term with no end turn or a passed end turn is over. */
export function chairTermExpired(
  termEndTurn: number | null | undefined,
  currentTurn: number
): boolean {
  return termEndTurn == null || termEndTurn <= currentTurn;
}

/** Tally chair votes from seated directors for currently seated seats. */
export function tallyChairVotes(opts: {
  votes: Record<string, number>;
  board: Array<{ seat: number; directorCharacterId?: unknown }>;
}): { winnerSeat: number | null; counts: Record<string, number> } {
  const seatedSeats = new Map<number, string>();
  for (const seat of opts.board) {
    if (seat.directorCharacterId != null && String(seat.directorCharacterId) !== "") {
      seatedSeats.set(seat.seat, String(seat.directorCharacterId));
    }
  }
  const seatedIds = new Set(seatedSeats.values());
  const counts: Record<string, number> = {};
  for (const [voterId, seatRaw] of Object.entries(opts.votes ?? {})) {
    if (!seatedIds.has(voterId)) continue;
    const seat = Number(seatRaw);
    if (!Number.isInteger(seat) || !seatedSeats.has(seat)) continue;
    counts[String(seat)] = (counts[String(seat)] ?? 0) + 1;
  }
  const ranked = [...seatedSeats.keys()]
    .map((seat) => ({ seat, votes: counts[String(seat)] ?? 0 }))
    .filter((row) => row.votes > 0)
    .sort((a, b) => b.votes - a.votes || a.seat - b.seat);
  return { winnerSeat: ranked.length > 0 ? ranked[0].seat : null, counts };
}

/**
 * Determine the winners of a board election.
 * Returns the list of winning candidate character ids.
 */
export function resolveBoardElection(opts: {
  candidates: Array<{ characterId: string; votes: number }>;
  seatsToFill: number;
}): string[] {
  const sorted = [...opts.candidates].sort((a, b) => b.votes - a.votes);
  const winners: string[] = [];
  const used = new Set<string>();
  for (const c of sorted) {
    if (winners.length >= opts.seatsToFill) break;
    if (used.has(c.characterId)) continue;
    used.add(c.characterId);
    winners.push(c.characterId);
  }
  return winners;
}

/**
 * Check if a character is eligible to run for the board.
 * Must be a shareholder with at least 1 share.
 */
export function isEligibleForBoard(shares: number, isImperial: boolean, isNpp: boolean): boolean {
  if (shares <= 0) return false;
  if (isImperial) return false;
  if (isNpp) return false;
  return true;
}

/**
 * Check if a board can approve a major decision.
 * Requires a quorum (majority of seats filled) and a majority vote.
 */
export function boardCanApprove(opts: {
  totalSeats: number;
  filledSeats: number;
  yesVotes: number;
}): boolean {
  const quorum = Math.ceil(opts.totalSeats / 2);
  if (opts.filledSeats < quorum) return false;
  const majority = Math.floor(opts.filledSeats / 2) + 1;
  return opts.yesVotes >= majority;
}

/**
 * Compute the board's dividend recommendation.
 */
export function boardDividendRecommendation(opts: {
  currentRate: number;
  boardSize: number;
  filledSeats: number;
  averageShareholdingPct: number;
}): number {
  const baseRate = opts.currentRate;
  const pressure = opts.averageShareholdingPct > 0.3 ? 1.1 : 0.9;
  const recommended = Math.min(100, Math.max(0, baseRate * pressure));
  return Math.round(recommended * 10) / 10;
}

/**
 * Format a board seat status for display.
 */
export function formatSeatStatus(seat: {
  directorName: string | null;
  termEndTurn: number;
  currentTurn: number;
}): string {
  if (!seat.directorName) return "Vacant";
  const turnsLeft = seat.termEndTurn - seat.currentTurn;
  if (turnsLeft <= 0) return `${seat.directorName} (term ending)`;
  if (turnsLeft <= 12) return `${seat.directorName} (${turnsLeft} turns left)`;
  return seat.directorName;
}

/**
 * Compute director compensation based on seat and committee role.
 */
export function directorCompensation(opts: {
  basePay: number;
  isChair: boolean;
  committeeCount: number;
  boardEffectiveness: number;
}): number {
  let pay = opts.basePay;
  if (opts.isChair) pay *= 1.5;
  pay += opts.committeeCount * 100;
  // Effectiveness bonus: up to 50% extra for high-performing boards
  const bonus = Math.round(pay * (opts.boardEffectiveness / 200));
  return pay + bonus;
}

/**
 * Compute board effectiveness score from metrics.
 */
export function computeBoardEffectiveness(opts: {
  filledSeats: number;
  totalSeats: number;
  meetingsHeld: number;
  decisionsApproved: number;
  decisionsRejected: number;
  shareholderApprovalPct: number;
}): BoardEffectiveness {
  const attendance =
    opts.totalSeats > 0 ? Math.round((opts.filledSeats / opts.totalSeats) * 100) : 0;
  const totalDecisions = opts.decisionsApproved + opts.decisionsRejected;
  const decisionSpeed =
    totalDecisions > 0
      ? Math.min(100, Math.round((opts.decisionsApproved / totalDecisions) * 100))
      : 50;
  const shareholderSatisfaction = Math.min(
    100,
    Math.max(0, Math.round(opts.shareholderApprovalPct))
  );
  const overallScore = Math.round(
    attendance * 0.3 + decisionSpeed * 0.3 + shareholderSatisfaction * 0.4
  );
  return { attendance, decisionSpeed, shareholderSatisfaction, overallScore };
}

/**
 * Check if a board can veto a major decision.
 * Requires at least 2 directors voting no.
 */
export function boardCanVeto(opts: { noVotes: number; filledSeats: number }): boolean {
  if (opts.filledSeats < 3) return false;
  return opts.noVotes >= 2;
}

/**
 * Determine the outcome of a CEO confidence vote.
 * If majority of directors vote no confidence, CEO is removed.
 */
export function ceoConfidenceVoteOutcome(opts: {
  yesVotes: number;
  noVotes: number;
  totalDirectors: number;
}): "retained" | "removed" | "pending" {
  const total = opts.yesVotes + opts.noVotes;
  if (total < Math.ceil(opts.totalDirectors / 2)) return "pending";
  if (opts.noVotes > opts.yesVotes) return "removed";
  return "retained";
}

/**
 * Compute the board's influence on share price.
 * A strong board boosts investor confidence.
 */
export function boardSharePriceInfluence(opts: {
  effectiveness: number;
  filledSeats: number;
  totalSeats: number;
  hasSuperShares: boolean;
}): number {
  const fillRatio = opts.totalSeats > 0 ? opts.filledSeats / opts.totalSeats : 0;
  const base = 1.0;
  const effectivenessBonus = (opts.effectiveness / 100) * 0.05;
  const fillBonus = fillRatio * 0.03;
  const superBonus = opts.hasSuperShares ? 0.02 : 0;
  return base + effectivenessBonus + fillBonus + superBonus;
}

/**
 * Assign committees to board seats.
 * Distributes seats across committees evenly.
 */
export function assignCommittees(opts: {
  seatCount: number;
  filledSeats: number[];
}): CommitteeAssignment[] {
  const committees: BoardCommittee[] = ["audit", "compensation", "nomination", "executive"];
  const assignments: CommitteeAssignment[] = [];
  for (let i = 0; i < committees.length; i++) {
    const chairIdx = i < opts.filledSeats.length ? opts.filledSeats[i] : null;
    if (chairIdx === null) continue;
    const members = opts.filledSeats.filter((s, idx) => idx !== i && idx < opts.filledSeats.length);
    assignments.push({
      committee: committees[i],
      chairSeat: chairIdx,
      memberSeats: members.slice(0, 2),
    });
  }
  return assignments;
}

/**
 * Check if a character can chair a committee.
 * Requires being a director for at least one term.
 */
export function canChairCommittee(opts: { termsServed: number; isDirector: boolean }): boolean {
  return opts.isDirector && opts.termsServed >= 1;
}

/**
 * Compute the voting weight for a board agenda item.
 * Directors vote 1:1; super-share holders get extra weight in shareholder ratification.
 */
export function agendaVoteWeight(opts: {
  isDirector: boolean;
  shares: number;
  superShares: number;
  superShareMultiplier: number;
}): number {
  if (opts.isDirector) return 1;
  return candidateElectionWeight(opts.shares, opts.superShares, opts.superShareMultiplier);
}

/**
 * Determine if an agenda item passes based on votes.
 */
export function resolveAgendaItem(opts: {
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  totalEligible: number;
}): AgendaStatus {
  const total = opts.yesVotes + opts.noVotes + opts.abstentions;
  if (total < Math.ceil(opts.totalEligible / 2)) return "tabled";
  if (opts.yesVotes > opts.noVotes) return "approved";
  if (opts.noVotes > opts.yesVotes) return "rejected";
  return "tabled";
}

/**
 * Compute the board's recommended investment threshold.
 * Boards with higher effectiveness recommend larger investments.
 */
export function boardInvestmentThreshold(opts: {
  effectiveness: number;
  liquidCapital: number;
}): number {
  const base = opts.liquidCapital * 0.1;
  const multiplier = 1 + (opts.effectiveness / 100) * 0.5;
  return Math.round(base * multiplier);
}

// ── Expanded Governance Constants ──
export const BOARD_MAX_CONSECUTIVE_TERMS = 3;
export const BOARD_OBSERVER_THRESHOLD_PCT = 0.05;
export const POISON_PILL_TRIGGER_PCT = 0.15;
export const POISON_PILL_DILUTION_FACTOR = 2;
export const GOLDEN_PARACHUTE_MULTIPLIER = 3;
export const DO_INSURANCE_BASE_COST = 200;
export const GOVERNANCE_RATING_THRESHOLDS = { A: 85, B: 70, C: 55, D: 40 };
export const MAX_PROXIES_PER_HOLDER = 10;
export const BOARD_MEETING_QUORUM_PCT = 0.5;
export const PROPOSAL_MIN_OWNERSHIP_PCT = 0.01;
export const RECALL_PETITION_THRESHOLD_PCT = 0.1;
export const NOMINATION_ENDORSEMENT_MIN_TERMS = 1;
export const BOARD_DIVERSITY_IDEAL = 0.6;
export const EXEC_SESSION_MIN_DIRECTORS = 2;
export const SAY_ON_PAY_APPROVAL_THRESHOLD = 0.5;
