/**
 * Expanded Board of Directors governance rules.
 *
 * Pure data in, plain data out. No DB, no clock, no randomness.
 * Extends the base rules in ./rules.ts with advanced governance mechanics
 * that make board participation more valuable for investors.
 */

import { candidateElectionWeight } from "./rules";

// ── Constants ────────────────────────────────────────────────────────────────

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

// ── Board Chair ──────────────────────────────────────────────────────────────

export function canBeChair(opts: {
  isDirector: boolean;
  termsServed: number;
  votesReceived: number;
}): boolean {
  if (!opts.isDirector) return false;
  if (opts.termsServed < 1) return false;
  if (opts.votesReceived < 1) return false;
  return true;
}

export function chairTieBreaker(opts: {
  isChair: boolean;
  yesVotes: number;
  noVotes: number;
}): number {
  if (!opts.isChair) return 0;
  if (opts.yesVotes === opts.noVotes) return 1;
  return 0;
}

export function chairCompensationPremium(basePay: number): number {
  return Math.round(basePay * 0.5);
}

// ── Director Term Limits ─────────────────────────────────────────────────────

export function isTermLimited(opts: { termsServed: number; maxTerms?: number }): boolean {
  const max = opts.maxTerms ?? BOARD_MAX_CONSECUTIVE_TERMS;
  return opts.termsServed >= max;
}

export function reElectionEligible(opts: {
  termsServed: number;
  maxTerms?: number;
  isTermLimited: boolean;
}): boolean {
  if (opts.isTermLimited) return false;
  const max = opts.maxTerms ?? BOARD_MAX_CONSECUTIVE_TERMS;
  return opts.termsServed < max;
}

export function remainingTerms(opts: { termsServed: number; maxTerms?: number }): number {
  const max = opts.maxTerms ?? BOARD_MAX_CONSECUTIVE_TERMS;
  return Math.max(0, max - opts.termsServed);
}

// ── Board Independence ───────────────────────────────────────────────────────

export function boardIndependenceScore(opts: {
  independentDirectors: number;
  totalDirectors: number;
}): number {
  if (opts.totalDirectors <= 0) return 0;
  return Math.round((opts.independentDirectors / opts.totalDirectors) * 100);
}

export function meetsIndependenceRequirement(opts: {
  independentDirectors: number;
  totalDirectors: number;
}): boolean {
  if (opts.totalDirectors <= 0) return false;
  return opts.independentDirectors > opts.totalDirectors / 2;
}

export function independenceSharePriceBonus(opts: { independenceScore: number }): number {
  return 1 + (opts.independenceScore / 100) * 0.03;
}

// ── CEO Compensation Review (Say on Pay) ─────────────────────────────────────

export function ceoCompensationRecommendation(opts: {
  trailingProfit: number;
  boardEffectiveness: number;
  ceoLevel: number;
  currentSalary: number;
}): number {
  const base = opts.currentSalary;
  const profitBonus = opts.trailingProfit > 0 ? opts.trailingProfit * 0.001 : 0;
  const effectivenessBonus = (opts.boardEffectiveness / 100) * base * 0.1;
  const levelBonus = opts.ceoLevel * base * 0.02;
  return Math.round(base + profitBonus + effectivenessBonus + levelBonus);
}

export function sayOnPayOutcome(opts: {
  yesVotes: number;
  noVotes: number;
  totalShares: number;
}): "approved" | "rejected" | "advisory" {
  const total = opts.yesVotes + opts.noVotes;
  if (total <= 0) return "advisory";
  const approvalPct = opts.yesVotes / total;
  if (approvalPct >= SAY_ON_PAY_APPROVAL_THRESHOLD) return "approved";
  return "rejected";
}

export function ceoPayRatio(opts: { ceoCompensation: number; medianWorkerPay: number }): number {
  if (opts.medianWorkerPay <= 0) return 0;
  return Math.round((opts.ceoCompensation / opts.medianWorkerPay) * 10) / 10;
}

// ── Shareholder Proposals ────────────────────────────────────────────────────

export type ProposalCategory =
  "dividend" | "governance" | "social" | "environmental" | "executive" | "strategic";

export interface ShareholderProposal {
  id: string;
  title: string;
  description: string;
  category: ProposalCategory;
  proposerId: string;
  proposerName: string;
  proposedTurn: number;
  closesTurn: number;
  status: "open" | "passed" | "failed" | "implemented" | "withdrawn";
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  snapshotTotalShares: number;
  binding: boolean;
}

export function isEligibleToPropose(opts: {
  shares: number;
  totalShares: number;
  ownershipPct?: number;
}): boolean {
  if (opts.shares <= 0 || opts.totalShares <= 0) return false;
  const pct = opts.ownershipPct ?? opts.shares / opts.totalShares;
  return pct >= PROPOSAL_MIN_OWNERSHIP_PCT;
}

export function resolveShareholderProposal(opts: {
  yesVotes: number;
  noVotes: number;
  abstentions: number;
  totalEligible: number;
}): "passed" | "failed" | "tabled" {
  const total = opts.yesVotes + opts.noVotes + opts.abstentions;
  if (total < Math.ceil(opts.totalEligible / 2)) return "tabled";
  if (opts.yesVotes > opts.noVotes) return "passed";
  if (opts.noVotes > opts.yesVotes) return "failed";
  return "tabled";
}

export function proposalPassageThreshold(opts: { binding: boolean }): number {
  return opts.binding ? 0.66 : 0.5;
}

// ── Director Recall ──────────────────────────────────────────────────────────

export function recallPetitionThreshold(opts: { totalShares: number }): number {
  return Math.ceil(opts.totalShares * RECALL_PETITION_THRESHOLD_PCT);
}

export function recallVoteOutcome(opts: {
  yesVotes: number;
  noVotes: number;
  totalEligible: number;
}): "recalled" | "retained" | "pending" {
  const total = opts.yesVotes + opts.noVotes;
  if (total < Math.ceil(opts.totalEligible / 2)) return "pending";
  if (opts.yesVotes > opts.noVotes * 2) return "recalled";
  return "retained";
}

export function canBeRecalled(opts: { termsServed: number; isFoundingDirector: boolean }): boolean {
  if (opts.isFoundingDirector && opts.termsServed < 2) return false;
  return true;
}

// ── Board Observer Seats ─────────────────────────────────────────────────────

export function observerEligibility(opts: {
  shares: number;
  totalShares: number;
  threshold?: number;
}): boolean {
  if (opts.totalShares <= 0) return false;
  const pct = opts.shares / opts.totalShares;
  const threshold = opts.threshold ?? BOARD_OBSERVER_THRESHOLD_PCT;
  return pct >= threshold;
}

export function observerInfluence(opts: { shares: number; totalShares: number }): number {
  if (opts.totalShares <= 0) return 0;
  return Math.round((opts.shares / opts.totalShares) * 100);
}

// ── Poison Pill Defense ──────────────────────────────────────────────────────

export function poisonPillTrigger(opts: {
  acquirerShares: number;
  totalShares: number;
  threshold?: number;
}): boolean {
  if (opts.totalShares <= 0) return false;
  const pct = opts.acquirerShares / opts.totalShares;
  const threshold = opts.threshold ?? POISON_PILL_TRIGGER_PCT;
  return pct >= threshold;
}

export function poisonPillDilution(opts: {
  currentShares: number;
  dilutionFactor?: number;
}): number {
  const factor = opts.dilutionFactor ?? POISON_PILL_DILUTION_FACTOR;
  return Math.round(opts.currentShares * factor);
}

export function poisonPillAdoptionCost(opts: {
  boardSize: number;
  legalComplexity: number;
}): number {
  return Math.round(opts.boardSize * 1000 * (1 + opts.legalComplexity / 10));
}

// ── Golden Parachute ──────────────────────────────────────────────────────────

export function goldenParachuteAmount(opts: {
  ceoSalary: number;
  yearsOfService: number;
  multiplier?: number;
}): number {
  const mult = opts.multiplier ?? GOLDEN_PARACHUTE_MULTIPLIER;
  return Math.round(opts.ceoSalary * opts.yearsOfService * mult);
}

export function goldenParachuteTriggered(opts: {
  removalType: "with_cause" | "without_cause" | "resignation";
  hasGoldenParachute: boolean;
}): boolean {
  if (!opts.hasGoldenParachute) return false;
  return opts.removalType === "without_cause";
}

// ── Audit Committee Report ───────────────────────────────────────────────────

export interface AuditReport {
  score: number;
  findings: string[];
  riskLevel: "low" | "medium" | "high" | "critical";
}

export function computeAuditScore(opts: {
  financialTransparency: number;
  internalControls: number;
  compliance: number;
  meetingsHeld: number;
}): number {
  const base = (opts.financialTransparency + opts.internalControls + opts.compliance) / 3;
  const meetingBonus = Math.min(10, opts.meetingsHeld * 2);
  return Math.min(100, Math.round(base + meetingBonus));
}

export function auditRiskLevel(score: number): "low" | "medium" | "high" | "critical" {
  if (score >= 80) return "low";
  if (score >= 60) return "medium";
  if (score >= 40) return "high";
  return "critical";
}

export function generateAuditFindings(opts: {
  auditScore: number;
  dividendRate: number;
  liquidCapital: number;
  debtLevel: number;
}): string[] {
  const findings: string[] = [];
  if (opts.auditScore < 60) findings.push("Internal controls need strengthening");
  if (opts.dividendRate > 80) findings.push("Dividend payout ratio is unusually high");
  if (opts.liquidCapital < 0) findings.push("Negative liquid capital detected");
  if (opts.debtLevel > 0.5) findings.push("Debt-to-equity ratio exceeds recommended threshold");
  if (findings.length === 0) findings.push("No material findings; financial health is sound");
  return findings;
}

// ── Board Evaluation ─────────────────────────────────────────────────────────

export function boardEvaluationScore(opts: {
  peerReviewAvg: number;
  selfAssessmentAvg: number;
  attendanceAvg: number;
  decisionQualityAvg: number;
}): number {
  return Math.round(
    opts.peerReviewAvg * 0.3 +
      opts.selfAssessmentAvg * 0.2 +
      opts.attendanceAvg * 0.25 +
      opts.decisionQualityAvg * 0.25
  );
}

export function governanceRating(opts: {
  effectiveness: number;
  independence: number;
  diversity: number;
  evaluation: number;
}): "A" | "B" | "C" | "D" | "F" {
  const composite = Math.round(
    opts.effectiveness * 0.3 +
      opts.independence * 0.25 +
      opts.diversity * 0.2 +
      opts.evaluation * 0.25
  );
  if (composite >= GOVERNANCE_RATING_THRESHOLDS.A) return "A";
  if (composite >= GOVERNANCE_RATING_THRESHOLDS.B) return "B";
  if (composite >= GOVERNANCE_RATING_THRESHOLDS.C) return "C";
  if (composite >= GOVERNANCE_RATING_THRESHOLDS.D) return "D";
  return "F";
}

// ── Staggered Board Terms ─────────────────────────────────────────────────────

export function staggeredTermLength(opts: {
  seatIndex: number;
  totalSeats: number;
  baseTerm?: number;
}): number {
  const base = opts.baseTerm ?? 48;
  const third = Math.ceil(opts.totalSeats / 3);
  if (opts.seatIndex < third) return base;
  if (opts.seatIndex < third * 2) return Math.round(base * 1.25);
  return Math.round(base * 1.5);
}

// ── Majority Voting ──────────────────────────────────────────────────────────

export function majorityVoteRequired(opts: {
  votesFor: number;
  votesAgainst: number;
  totalVoters: number;
}): boolean {
  if (opts.totalVoters <= 0) return false;
  return opts.votesFor > opts.totalVoters / 2;
}

export function voteMargin(opts: { votesFor: number; votesAgainst: number }): number {
  const total = opts.votesFor + opts.votesAgainst;
  if (total <= 0) return 0;
  return Math.round(((opts.votesFor - opts.votesAgainst) / total) * 100);
}

// ── Nominating Committee Slate ────────────────────────────────────────────────

export function vetCandidate(opts: {
  shares: number;
  termsServed: number;
  isIndependent: boolean;
  hasConflicts: boolean;
  isShareholder: boolean;
}): { eligible: boolean; endorsed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  let eligible = true;
  let endorsed = false;
  if (!opts.isShareholder || opts.shares <= 0) {
    eligible = false;
    reasons.push("Must be a shareholder with at least one share");
  }
  if (opts.hasConflicts) {
    eligible = false;
    reasons.push("Conflicts of interest detected");
  }
  if (opts.termsServed >= NOMINATION_ENDORSEMENT_MIN_TERMS && opts.isIndependent) {
    endorsed = true;
    reasons.push("Endorsed by nominating committee");
  }
  if (opts.termsServed === 0) {
    reasons.push("First-time candidate; no track record");
  }
  return { eligible, endorsed, reasons };
}

export function slateStrength(opts: { endorsedCount: number; totalCount: number }): number {
  if (opts.totalCount <= 0) return 0;
  return Math.round((opts.endorsedCount / opts.totalCount) * 100);
}

// ── Proxy Voting ─────────────────────────────────────────────────────────────

export function proxyVoteWeight(opts: {
  proxyShares: number;
  superShares: number;
  superShareMultiplier: number;
}): number {
  return candidateElectionWeight(opts.proxyShares, opts.superShares, opts.superShareMultiplier);
}

export function canAcceptProxy(opts: { currentProxies: number; maxProxies?: number }): boolean {
  const max = opts.maxProxies ?? MAX_PROXIES_PER_HOLDER;
  return opts.currentProxies < max;
}

export function totalProxiedPower(opts: {
  proxies: Array<{ shares: number; superShares: number }>;
}): number {
  return opts.proxies.reduce(
    (sum, p) => sum + candidateElectionWeight(p.shares, p.superShares, 2),
    0
  );
}

// ── Board Diversity ──────────────────────────────────────────────────────────

export function boardDiversityScore(opts: {
  uniqueShareholders: number;
  totalDirectors: number;
  independentDirectors: number;
}): number {
  if (opts.totalDirectors <= 0) return 0;
  const representation = Math.min(1, opts.uniqueShareholders / opts.totalDirectors);
  const independence = opts.independentDirectors / opts.totalDirectors;
  return Math.round((representation * 0.5 + independence * 0.5) * 100);
}

export function meetsDiversityTarget(opts: { diversityScore: number; target?: number }): boolean {
  const target = opts.target ?? Math.round(BOARD_DIVERSITY_IDEAL * 100);
  return opts.diversityScore >= target;
}

// ── Board Meeting Minutes ────────────────────────────────────────────────────

export interface MeetingMinutes {
  turn: number;
  attendees: number[];
  decisions: string[];
  votes: Record<string, { yes: number; no: number; abstain: number }>;
  quorumMet: boolean;
}

export function createMeetingMinutes(opts: {
  turn: number;
  attendees: number[];
  totalSeats: number;
  decisions: string[];
  votes: Record<string, { yes: number; no: number; abstain: number }>;
}): MeetingMinutes {
  const quorum = Math.ceil(opts.totalSeats * BOARD_MEETING_QUORUM_PCT);
  return {
    turn: opts.turn,
    attendees: opts.attendees,
    decisions: opts.decisions,
    votes: opts.votes,
    quorumMet: opts.attendees.length >= quorum,
  };
}

export function formatMeetingMinutes(minutes: MeetingMinutes): string {
  const lines: string[] = [];
  lines.push(`Board Meeting - Turn ${minutes.turn}`);
  lines.push(
    `Attendance: ${minutes.attendees.length} directors${minutes.quorumMet ? " (quorum met)" : " (no quorum)"}`
  );
  if (minutes.decisions.length > 0) {
    lines.push("Decisions:");
    for (const d of minutes.decisions) lines.push(`  - ${d}`);
  }
  return lines.join("\n");
}

// ── Executive Session ────────────────────────────────────────────────────────

export function executiveSessionEligible(opts: {
  isDirector: boolean;
  isCEO: boolean;
  nonCeoDirectors: number;
}): boolean {
  if (opts.isCEO) return false;
  if (!opts.isDirector) return false;
  return opts.nonCeoDirectors >= EXEC_SESSION_MIN_DIRECTORS;
}

export function executiveSessionPrivacy(opts: {
  attendees: number;
  sensitiveTopics: number;
}): "standard" | "confidential" | "restricted" {
  if (opts.sensitiveTopics >= 3) return "restricted";
  if (opts.sensitiveTopics >= 1) return "confidential";
  return "standard";
}

// ── D&O Insurance ────────────────────────────────────────────────────────────

export function doInsuranceCost(opts: {
  boardSize: number;
  riskLevel: number;
  coverageAmount: number;
}): number {
  const base = DO_INSURANCE_BASE_COST * opts.boardSize;
  const riskMultiplier = 1 + opts.riskLevel / 100;
  const coverageFactor = opts.coverageAmount / 100000;
  return Math.round(base * riskMultiplier * coverageFactor);
}

export function doInsuranceBenefit(opts: { coverageAmount: number; premiumPaid: number }): number {
  return Math.round(opts.coverageAmount - opts.premiumPaid);
}

// ── Activist Shareholder ──────────────────────────────────────────────────────

export function activistCampaignCost(opts: {
  sharesNeeded: number;
  campaignDuration: number;
  legalCosts: number;
}): number {
  return Math.round(opts.sharesNeeded * 0.01 + opts.campaignDuration * 5000 + opts.legalCosts);
}

export function activistCampaignSuccess(opts: {
  activistShares: number;
  totalShares: number;
  supporterShares: number;
  threshold: number;
}): boolean {
  const totalSupport = opts.activistShares + opts.supporterShares;
  return totalSupport / opts.totalShares >= opts.threshold;
}

// ── Board Performance Bonus ───────────────────────────────────────────────────

export function boardPerformanceBonus(opts: {
  effectiveness: number;
  sharePriceChange: number;
  dividendGrowth: number;
  baseBonus: number;
}): number {
  const effectivenessMultiplier = opts.effectiveness / 100;
  const priceMultiplier = 1 + opts.sharePriceChange;
  const dividendMultiplier = 1 + opts.dividendGrowth;
  return Math.round(
    opts.baseBonus * effectivenessMultiplier * priceMultiplier * dividendMultiplier
  );
}

export function totalBoardCompensation(opts: {
  directors: Array<{ compensation: number; bonus: number }>;
}): number {
  return opts.directors.reduce((sum, d) => sum + d.compensation + d.bonus, 0);
}

// ── Board Reputation ─────────────────────────────────────────────────────────

export function boardReputation(opts: {
  effectiveness: number;
  independence: number;
  diversity: number;
  evaluation: number;
  scandals: number;
}): number {
  const base = (opts.effectiveness + opts.independence + opts.diversity + opts.evaluation) / 4;
  const scandalPenalty = opts.scandals * 15;
  return Math.max(0, Math.min(100, Math.round(base - scandalPenalty)));
}

export function reputationSharePriceMultiplier(opts: { reputation: number }): number {
  return 1 + (opts.reputation - 50) / 1000;
}

// ── Board Succession Planning ─────────────────────────────────────────────────

export function successionReadiness(opts: {
  internalCandidates: number;
  externalCandidates: number;
  avgPreparationLevel: number;
}): number {
  const candidateScore = Math.min(100, (opts.internalCandidates + opts.externalCandidates) * 15);
  const prepScore = opts.avgPreparationLevel;
  return Math.round(candidateScore * 0.4 + prepScore * 0.6);
}

export function hasAdequateSuccession(opts: { readiness: number; threshold?: number }): boolean {
  const threshold = opts.threshold ?? 60;
  return opts.readiness >= threshold;
}

// ── Committee Effectiveness ───────────────────────────────────────────────────

export function committeeEffectiveness(opts: {
  meetingsHeld: number;
  decisionsMade: number;
  memberAttendance: number;
  expertiseLevel: number;
}): number {
  const meetingScore = Math.min(100, opts.meetingsHeld * 10);
  const decisionScore = Math.min(100, opts.decisionsMade * 5);
  const attendanceScore = opts.memberAttendance;
  const expertiseScore = opts.expertiseLevel;
  return Math.round(
    meetingScore * 0.2 + decisionScore * 0.3 + attendanceScore * 0.25 + expertiseScore * 0.25
  );
}

export type CommitteeHealth = "excellent" | "good" | "fair" | "poor";

export function committeeHealth(opts: {
  audit: number;
  compensation: number;
  nomination: number;
  executive: number;
}): CommitteeHealth {
  const avg = (opts.audit + opts.compensation + opts.nomination + opts.executive) / 4;
  if (avg >= 80) return "excellent";
  if (avg >= 60) return "good";
  if (avg >= 40) return "fair";
  return "poor";
}

// ── Risk Management ──────────────────────────────────────────────────────────

export function riskManagementScore(opts: {
  riskIdentification: number;
  riskMitigation: number;
  riskMonitoring: number;
  crisisPreparedness: number;
}): number {
  return Math.round(
    opts.riskIdentification * 0.3 +
      opts.riskMitigation * 0.3 +
      opts.riskMonitoring * 0.25 +
      opts.crisisPreparedness * 0.15
  );
}

export function needsRiskReview(opts: { riskScore: number; threshold?: number }): boolean {
  const threshold = opts.threshold ?? 50;
  return opts.riskScore < threshold;
}

// ── Communication ────────────────────────────────────────────────────────────

export function communicationEffectiveness(opts: {
  transparency: number;
  responsiveness: number;
  clarity: number;
  frequency: number;
}): number {
  return Math.round(
    opts.transparency * 0.3 +
      opts.responsiveness * 0.25 +
      opts.clarity * 0.25 +
      opts.frequency * 0.2
  );
}

export function shareholderEngagement(opts: {
  attendanceRate: number;
  questionCount: number;
  votingParticipation: number;
}): number {
  return Math.round(
    opts.attendanceRate * 0.4 +
      Math.min(100, opts.questionCount * 5) * 0.2 +
      opts.votingParticipation * 0.4
  );
}

// ── Strategy & ESG ───────────────────────────────────────────────────────────

export function strategicOversight(opts: {
  strategyReviewFrequency: number;
  competitiveAnalysis: number;
  innovationOversight: number;
  esgOversight: number;
}): number {
  return Math.round(
    opts.strategyReviewFrequency * 0.3 +
      opts.competitiveAnalysis * 0.25 +
      opts.innovationOversight * 0.25 +
      opts.esgOversight * 0.2
  );
}

export function esgScore(opts: {
  environmental: number;
  social: number;
  governance: number;
}): number {
  return Math.round(opts.environmental * 0.3 + opts.social * 0.3 + opts.governance * 0.4);
}

export function esgSharePricePremium(opts: { esgScore: number }): number {
  return 1 + (opts.esgScore - 50) / 2000;
}

// ── Board Chair Election ──────────────────────────────────────────────────────

export function electBoardChair(opts: {
  candidates: Array<{ seat: number; votes: number; termsServed: number }>;
}): number | null {
  const eligible = opts.candidates.filter((c) => c.termsServed >= 1);
  if (eligible.length === 0) return null;
  const sorted = [...eligible].sort((a, b) => b.votes - a.votes);
  return sorted[0]?.seat ?? null;
}

// ── Board Observer Management ─────────────────────────────────────────────────

export interface BoardObserver {
  characterId: string;
  name: string;
  shares: number;
  ownershipPct: number;
  influence: number;
  joinedTurn: number;
}

export function createObserver(opts: {
  characterId: string;
  name: string;
  shares: number;
  totalShares: number;
  currentTurn: number;
}): BoardObserver {
  return {
    characterId: opts.characterId,
    name: opts.name,
    shares: opts.shares,
    ownershipPct: opts.totalShares > 0 ? opts.shares / opts.totalShares : 0,
    influence: observerInfluence({ shares: opts.shares, totalShares: opts.totalShares }),
    joinedTurn: opts.currentTurn,
  };
}

// ── Board Meeting System ──────────────────────────────────────────────────────

export interface BoardMeeting {
  turn: number;
  agendaItems: string[];
  attendees: number[];
  quorumMet: boolean;
  decisions: string[];
  minutes: string;
}

export function scheduleBoardMeeting(opts: {
  currentTurn: number;
  agendaItemIds: string[];
  totalSeats: number;
}): BoardMeeting {
  return {
    turn: opts.currentTurn,
    agendaItems: opts.agendaItemIds,
    attendees: [],
    quorumMet: false,
    decisions: [],
    minutes: "",
  };
}

export function recordAttendance(opts: {
  meeting: BoardMeeting;
  attendingSeats: number[];
  totalSeats: number;
}): BoardMeeting {
  const quorum = Math.ceil(opts.totalSeats * BOARD_MEETING_QUORUM_PCT);
  return {
    ...opts.meeting,
    attendees: opts.attendingSeats,
    quorumMet: opts.attendingSeats.length >= quorum,
  };
}

// ── Board Notification System ─────────────────────────────────────────────────

export type BoardNotificationType =
  "election" | "agenda" | "recall" | "proposal" | "dividend" | "audit" | "evaluation";

export interface BoardNotification {
  type: BoardNotificationType;
  message: string;
  turn: number;
  priority: "low" | "medium" | "high" | "urgent";
}

export function createNotification(opts: {
  type: BoardNotificationType;
  message: string;
  turn: number;
  priority?: "low" | "medium" | "high" | "urgent";
}): BoardNotification {
  return {
    type: opts.type,
    message: opts.message,
    turn: opts.turn,
    priority: opts.priority ?? "medium",
  };
}

// ── Board Compliance ──────────────────────────────────────────────────────────

export function complianceScore(opts: {
  auditScore: number;
  meetingAttendance: number;
  filingTimeliness: number;
  disclosureQuality: number;
}): number {
  return Math.round(
    opts.auditScore * 0.3 +
      opts.meetingAttendance * 0.25 +
      opts.filingTimeliness * 0.25 +
      opts.disclosureQuality * 0.2
  );
}

export function needsComplianceReview(opts: { score: number; threshold?: number }): boolean {
  const threshold = opts.threshold ?? 60;
  return opts.score < threshold;
}
