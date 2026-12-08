"use client";

import { useState, useEffect, useCallback } from "react";
import { Toast } from "@/components/ui";
import type { ToastVariant } from "@/components/ui/Toast";
import type { CorporationDetail } from "./CorporationPageTypes";
import { fetchJson } from "@/lib/observability/fetchJson";
import { DenseSection } from "./dense/DenseKit";
import { useBoardFormState } from "./useBoardFormState";
import { formatCount, formatScore, formatPercent } from "@/lib/ui/numbers";

interface BoardSeat {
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

interface Committee {
  committee: string;
  chairSeat: number;
  memberSeats: number[];
}

interface Effectiveness {
  attendance: number;
  decisionSpeed: number;
  shareholderSatisfaction: number;
  overallScore: number;
}

interface AgendaItem {
  id: string;
  type: string;
  title: string;
  description: string;
  proposedBy: string;
  proposedTurn: number;
  status: string;
  yesVotes: number;
  noVotes: number;
  abstentions: number;
}

interface BoardData {
  seatCount: number;
  board: BoardSeat[];
  upForElection: number[];
  candidates: BoardCandidate[];
  currentTurn: number;
  totalVotingPower: number;
  effectiveness: Effectiveness;
  committees: Committee[];
  dividendRecommendation: number;
  investmentThreshold: number;
  sharePriceInfluence: number;
  agenda: AgendaItem[];
  boardChairSeat: number | null;
  boardReputation: number;
  governanceRating: string;
  boardDiversityScore: number;
  boardIndependenceScore: number;
  auditScore: number;
  auditRiskLevel: string;
  auditFindings: string[];
  ceoCompensation: number;
  ceoCompensationRecommendation: number;
  doInsuranceCoverage: number;
  doInsuranceCost: number;
  observers: Array<{
    characterId: string;
    name: string;
    shares: number;
    ownershipPct: number;
    influence: number;
    joinedTurn: number;
  }>;
  proposals: Array<{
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
    binding: boolean;
  }>;
  complianceScore: number;
  shareholderEngagement: number;
}

interface BoardTabProps {
  corporation: CorporationDetail;
  corpId: string;
  isCeo: boolean;
  myCharacterId: string | null;
  onRefresh: () => void;
}

const AGENDA_TYPE_LABELS: Record<string, string> = {
  dividend_change: "Dividend Change",
  major_acquisition: "Major Acquisition",
  major_sale: "Major Sale",
  ceo_confidence: "CEO Confidence Vote",
  policy_change: "Policy Change",
  spinoff: "Spin-off",
  merger: "Merger",
};

const COMMITTEE_LABELS: Record<string, string> = {
  audit: "Audit Committee",
  compensation: "Compensation Committee",
  nomination: "Nomination Committee",
  executive: "Executive Committee",
};

export default function BoardTab({
  corporation,
  corpId,
  isCeo,
  myCharacterId,
  onRefresh,
}: BoardTabProps) {
  const [boardData, setBoardData] = useState<BoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
  const [runningFor, setRunningFor] = useState<number | null>(null);
  const [votingFor, setVotingFor] = useState<string | null>(null);

  const form = useBoardFormState();
  const {
    setAgendaForm,
    showPropose,
    setShowPropose,
    agendaType,
    setAgendaType,
    agendaTitle,
    setAgendaTitle,
    agendaDesc,
    setAgendaDesc,
    proposing,
    setProposing,
    dividendRate,
    setDividendRate,
    submittingDividend,
    setSubmittingDividend,
    showResolution,
    setShowResolution,
    resolutionTitle,
    setResolutionTitle,
    resolutionDesc,
    setResolutionDesc,
    resolutionCategory,
    setResolutionCategory,
    resolutionBinding,
    setResolutionBinding,
    submittingResolution,
    setSubmittingResolution,
    observerName,
    setObserverName,
    observerShares,
    setObserverShares,
    submittingObserver,
    setSubmittingObserver,
    ceoSalary,
    setCeoSalary,
    submittingCeoComp,
    setSubmittingCeoComp,
    poisonPillActive,
    setPoisonPillActive,
    goldenParachute,
    setGoldenParachute,
    doCoverage,
    setDoCoverage,
    submittingInsurance,
    setSubmittingInsurance,
  } = form;

  const fetchBoard = useCallback(async () => {
    try {
      const data = await fetchJson<BoardData>(`/api/corporations/${corpId}/board`, {
        feature: "board-fetch",
      });
      setBoardData(data);
      setAgendaForm((f) => ({ ...f, dividendRate: data.dividendRecommendation }));
    } catch {
      setToast({ message: "Failed to load board data", variant: "error" });
    } finally {
      setLoading(false);
    }
  }, [corpId, setAgendaForm]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (cancelled) return;
      await fetchBoard();
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [fetchBoard]);

  async function handleRunForSeat(seat: number) {
    setRunningFor(seat);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_for_seat", seat }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed to run for seat", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setRunningFor(null);
    }
  }

  async function handleVote(candidateId: string) {
    setVotingFor(candidateId);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "vote", candidateId, seat: 0 }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed to vote", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setVotingFor(null);
    }
  }

  async function handleResign(seat: number) {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resign", seat }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
        onRefresh();
      } else {
        setToast({ message: data.error || "Failed to resign", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleProposeAgenda() {
    if (!agendaTitle.trim() || !agendaDesc.trim()) {
      setToast({ message: "Title and description are required", variant: "error" });
      return;
    }
    setProposing(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "propose_agenda",
          type: agendaType,
          title: agendaTitle,
          description: agendaDesc,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        setShowPropose(false);
        setAgendaTitle("");
        setAgendaDesc("");
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed to propose", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setProposing(false);
    }
  }

  async function handleVoteAgenda(agendaId: string, vote: "yes" | "no" | "abstain") {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "vote_agenda", agendaId, vote }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed to vote", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleApproveDividend() {
    setSubmittingDividend(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_dividend", rate: dividendRate }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        onRefresh();
      } else {
        setToast({ message: data.error || "Failed to update dividend", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setSubmittingDividend(false);
    }
  }

  async function handleElectChair(seat: number) {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "elect_chair", seat }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleProposeResolution() {
    if (!resolutionTitle.trim() || !resolutionDesc.trim()) {
      setToast({ message: "Title and description required", variant: "error" });
      return;
    }
    setSubmittingResolution(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "propose_resolution",
          title: resolutionTitle,
          description: resolutionDesc,
          category: resolutionCategory,
          binding: resolutionBinding,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        setShowResolution(false);
        setResolutionTitle("");
        setResolutionDesc("");
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setSubmittingResolution(false);
    }
  }

  async function handleVoteResolution(resolutionId: string, vote: "yes" | "no" | "abstain") {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "vote_resolution", resolutionId, vote }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleAdoptPoisonPill() {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: poisonPillActive ? "remove_poison_pill" : "adopt_poison_pill",
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        setPoisonPillActive(!poisonPillActive);
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleToggleGoldenParachute() {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: goldenParachute ? "disable_golden_parachute" : "enable_golden_parachute",
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        setGoldenParachute(!goldenParachute);
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handlePetitionRecall(seat: number) {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "petition_recall", seat }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleVoteRecall(seat: number) {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "vote_recall", seat, vote: "yes" }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleAppointObserver() {
    if (!observerName.trim() || observerShares <= 0) {
      setToast({ message: "Name and shares required", variant: "error" });
      return;
    }
    setSubmittingObserver(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "appoint_observer",
          characterId: myCharacterId ?? "",
          name: observerName,
          shares: observerShares,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        setObserverName("");
        setObserverShares(0);
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setSubmittingObserver(false);
    }
  }

  async function handleRemoveObserver(characterId: string) {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove_observer", characterId }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    }
  }

  async function handleApproveCeoComp() {
    setSubmittingCeoComp(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_ceo_compensation", salary: ceoSalary }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setSubmittingCeoComp(false);
    }
  }

  async function handlePurchaseInsurance() {
    setSubmittingInsurance(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "purchase_do_insurance", coverageAmount: doCoverage }),
      });
      const data = await res.json();
      if (res.ok) {
        setToast({ message: data.message, variant: "success" });
        void fetchBoard();
      } else {
        setToast({ message: data.error || "Failed", variant: "error" });
      }
    } catch {
      setToast({ message: "Network error", variant: "error" });
    } finally {
      setSubmittingInsurance(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-64 animate-pulse rounded bg-muted" />
      </div>
    );
  }

  if (!boardData) {
    return <div className="text-muted">Failed to load board data.</div>;
  }

  const myShareholder = corporation.shareholders.find((sh) => sh.characterId === myCharacterId);
  const isShareholder = !!myShareholder && myShareholder.shares > 0;
  const isDirector = boardData.board.some((s) => s.directorCharacterId === myCharacterId);

  return (
    <div className="space-y-6">
      {toast && (
        <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} />
      )}

      {/* ── Board overview ──────────────────────────────────────────── */}
      <DenseSection
        title="Board of Directors"
        meta={`${boardData.board.filter((s) => s.directorName).length} of ${boardData.seatCount} seats filled`}
      >
        <div className="space-y-3">
          <p className="text-body text-muted">
            The Board of Directors gives shareholders a voice in corporate governance. Directors are
            elected by shareholder vote, with super-share holders carrying extra weight. Board
            members oversee dividend policy, major acquisitions, CEO performance, and corporate
            strategy.
          </p>

          {/* Effectiveness metrics */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-card-border bg-card p-3 text-center">
              <div className="text-body-lg font-bold text-primary">
                {boardData.effectiveness.overallScore}
              </div>
              <div className="text-body-sm text-muted uppercase tracking-wide">Effectiveness</div>
            </div>
            <div className="rounded-lg border border-card-border bg-card p-3 text-center">
              <div className="text-body-lg font-bold text-foreground">
                {boardData.effectiveness.attendance}%
              </div>
              <div className="text-body-sm text-muted uppercase tracking-wide">Attendance</div>
            </div>
            <div className="rounded-lg border border-card-border bg-card p-3 text-center">
              <div className="text-body-lg font-bold text-foreground">
                {boardData.effectiveness.decisionSpeed}%
              </div>
              <div className="text-body-sm text-muted uppercase tracking-wide">Decision Speed</div>
            </div>
            <div className="rounded-lg border border-card-border bg-card p-3 text-center">
              <div className="text-body-lg font-bold text-foreground">
                {formatScore(boardData.sharePriceInfluence, 3)}x
              </div>
              <div className="text-body-sm text-muted uppercase tracking-wide">Price Influence</div>
            </div>
          </div>

          {/* Seats grid */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {boardData.board.map((seat) => (
              <div
                key={seat.seat}
                className="rounded-lg border border-card-border bg-card p-4 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-body-sm font-semibold text-muted uppercase tracking-wide">
                    Seat {seat.seat + 1}
                  </span>
                  {seat.upForElection && (
                    <span className="rounded-full bg-warning/20 px-2 py-0.5 text-body-sm font-medium text-warning">
                      Up for election
                    </span>
                  )}
                </div>
                <div className="text-body font-medium">
                  {seat.directorName ? (
                    <span className="text-foreground">{seat.directorName}</span>
                  ) : (
                    <span className="text-muted italic">Vacant</span>
                  )}
                </div>
                <div className="text-body-sm text-muted">{seat.status}</div>
                {seat.votesReceived > 0 && (
                  <div className="text-body-sm text-muted">
                    {formatCount(seat.votesReceived)} votes received
                  </div>
                )}
                {seat.directorName && (
                  <div className="text-body-sm text-muted">
                    Compensation: {formatCount(seat.compensation)}/turn
                  </div>
                )}
                {seat.directorCharacterId === myCharacterId && (
                  <button
                    type="button"
                    onClick={() => handleResign(seat.seat)}
                    className="mt-2 rounded border border-error/30 px-2 py-1 text-body-sm text-error hover:bg-error/10 transition-colors"
                  >
                    Resign
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </DenseSection>

      {/* ── Committees ─────────────────────────────────────────────── */}
      {boardData.committees.length > 0 && (
        <DenseSection title="Board Committees" meta={`${boardData.committees.length} active`}>
          <div className="grid gap-3 sm:grid-cols-2">
            {boardData.committees.map((c) => (
              <div
                key={c.committee}
                className="rounded-lg border border-card-border bg-card p-3 space-y-1"
              >
                <div className="text-body font-medium">
                  {COMMITTEE_LABELS[c.committee] ?? c.committee}
                </div>
                <div className="text-body-sm text-muted">Chair: Seat {c.chairSeat + 1}</div>
                <div className="text-body-sm text-muted">
                  Members: {c.memberSeats.map((s) => `Seat ${s + 1}`).join(", ")}
                </div>
              </div>
            ))}
          </div>
        </DenseSection>
      )}

      {/* ── Elections ──────────────────────────────────────────────── */}
      {isShareholder && (
        <DenseSection
          title="Board Elections"
          meta={`${boardData.candidates.length} eligible candidates`}
        >
          <div className="space-y-3">
            <p className="text-body text-muted">
              Shareholders with at least one share may run for an open board seat. Voting power is
              weighted by shares held, with super shares counting extra. Elections resolve at the
              end of each turn.
            </p>

            {boardData.upForElection.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-body-sm font-semibold text-muted uppercase tracking-wide">
                  Run for a seat
                </h4>
                <div className="flex flex-wrap gap-2">
                  {boardData.upForElection.map((seatIdx) => (
                    <button
                      key={seatIdx}
                      type="button"
                      onClick={() => handleRunForSeat(seatIdx)}
                      disabled={runningFor === seatIdx}
                      className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors disabled:opacity-50"
                    >
                      {runningFor === seatIdx ? "Running..." : `Run for Seat ${seatIdx + 1}`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {boardData.candidates.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-body-sm font-semibold text-muted uppercase tracking-wide">
                  Eligible candidates
                </h4>
                <div className="divide-y divide-card-border/60">
                  {boardData.candidates.map((candidate) => (
                    <div
                      key={candidate.characterId}
                      className="flex items-center justify-between py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-body font-medium truncate">{candidate.name}</div>
                        <div className="text-body-sm text-muted">
                          {formatCount(candidate.shares)} shares
                          {candidate.superShares > 0 && (
                            <span className="ml-1 text-warning">
                              ({candidate.superShares} super)
                            </span>
                          )}
                          {" · "}
                          {formatCount(candidate.votingPower)} voting power
                        </div>
                      </div>
                      {boardData.upForElection.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleVote(candidate.characterId)}
                          disabled={votingFor === candidate.characterId}
                          className="rounded border border-card-border px-2 py-1 text-body-sm hover:bg-muted transition-colors disabled:opacity-50"
                        >
                          {votingFor === candidate.characterId ? "Voting..." : "Vote"}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {boardData.candidates.length === 0 && (
              <p className="text-body text-muted italic">
                No eligible candidates yet. Shareholders must hold at least one share to run for the
                board.
              </p>
            )}
          </div>
        </DenseSection>
      )}

      {/* ── Dividend approval (directors only) ─────────────────────── */}
      {isDirector && (
        <DenseSection title="Dividend Policy" meta="Board approval required">
          <div className="space-y-3">
            <p className="text-body text-muted">
              The board reviews and approves the corporation&apos;s dividend rate. Recommended rate
              based on board analysis:{" "}
              <span className="font-medium text-foreground">
                {boardData.dividendRecommendation}%
              </span>
            </p>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={dividendRate}
                onChange={(e) => setDividendRate(Number(e.target.value))}
                className="flex-1"
              />
              <span className="text-body font-medium w-16 text-right">{dividendRate}%</span>
              <button
                type="button"
                onClick={handleApproveDividend}
                disabled={submittingDividend}
                className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
              >
                {submittingDividend ? "Approving..." : "Approve"}
              </button>
            </div>
          </div>
        </DenseSection>
      )}

      {/* ── Agenda / Proposals ─────────────────────────────────────── */}
      <DenseSection title="Board Agenda" meta={`${boardData.agenda.length} items`}>
        <div className="space-y-3">
          <p className="text-body text-muted">
            Directors and shareholders can propose agenda items for board discussion and voting.
            Items include dividend changes, major acquisitions, CEO confidence votes, and policy
            changes.
          </p>

          {/* Propose new agenda item */}
          {(isShareholder || isDirector) && (
            <div>
              {!showPropose ? (
                <button
                  type="button"
                  onClick={() => setShowPropose(true)}
                  className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors"
                >
                  Propose Agenda Item
                </button>
              ) : (
                <div className="space-y-2 rounded-lg border border-card-border bg-card p-3">
                  <select
                    value={agendaType}
                    onChange={(e) => setAgendaType(e.target.value)}
                    className="w-full rounded border border-card-border bg-background px-2 py-1.5 text-body"
                  >
                    {Object.entries(AGENDA_TYPE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    placeholder="Title"
                    value={agendaTitle}
                    onChange={(e) => setAgendaTitle(e.target.value)}
                    className="w-full rounded border border-card-border bg-background px-2 py-1.5 text-body"
                  />
                  <textarea
                    placeholder="Description"
                    value={agendaDesc}
                    onChange={(e) => setAgendaDesc(e.target.value)}
                    rows={3}
                    className="w-full rounded border border-card-border bg-background px-2 py-1.5 text-body"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleProposeAgenda}
                      disabled={proposing}
                      className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
                    >
                      {proposing ? "Proposing..." : "Submit"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPropose(false)}
                      className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium hover:bg-muted transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Agenda list */}
          {boardData.agenda.length > 0 && (
            <div className="space-y-2">
              {boardData.agenda.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-card-border bg-card p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-body-sm font-medium text-primary">
                        {AGENDA_TYPE_LABELS[item.type] ?? item.type}
                      </span>
                      <h4 className="text-body font-medium">{item.title}</h4>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-body-sm font-medium ${
                        item.status === "approved"
                          ? "bg-success/20 text-success"
                          : item.status === "rejected"
                            ? "bg-error/20 text-error"
                            : item.status === "tabled"
                              ? "bg-muted text-muted-foreground"
                              : "bg-warning/20 text-warning"
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>
                  <p className="text-body-sm text-muted">{item.description}</p>
                  <div className="flex items-center gap-4 text-body-sm text-muted">
                    <span>Yes: {item.yesVotes}</span>
                    <span>No: {item.noVotes}</span>
                    <span>Abstain: {item.abstentions}</span>
                  </div>
                  {item.status === "pending" && isDirector && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleVoteAgenda(item.id, "yes")}
                        className="rounded border border-success/30 px-2 py-1 text-body-sm text-success hover:bg-success/10 transition-colors"
                      >
                        Vote Yes
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVoteAgenda(item.id, "no")}
                        className="rounded border border-error/30 px-2 py-1 text-body-sm text-error hover:bg-error/10 transition-colors"
                      >
                        Vote No
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVoteAgenda(item.id, "abstain")}
                        className="rounded border border-card-border px-2 py-1 text-body-sm hover:bg-muted transition-colors"
                      >
                        Abstain
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {boardData.agenda.length === 0 && (
            <p className="text-body text-muted italic">
              No agenda items yet. Propose one to get started.
            </p>
          )}
        </div>
      </DenseSection>

      {/* ── Investment threshold ───────────────────────────────────── */}
      {isDirector && (
        <DenseSection title="Investment Authority" meta="Board-approved">
          <p className="text-body text-muted">
            The board has approved investments up to{" "}
            <span className="font-medium text-foreground">
              {formatCount(boardData.investmentThreshold)}
            </span>{" "}
            without additional shareholder approval. Major investments above this threshold require
            a full board vote.
          </p>
        </DenseSection>
      )}

      {/* ── Board powers ────────────────────────────────────────────── */}
      <DenseSection title="Board Powers" meta="Governance">
        <ul className="space-y-1.5 text-body text-muted">
          <li className="flex items-start gap-2">
            <span className="mt-0.5 text-primary">•</span>
            <span>
              <strong className="text-foreground">Dividend approval:</strong> The board reviews and
              approves dividend rate changes proposed by the CEO.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 text-primary">•</span>
            <span>
              <strong className="text-foreground">Major deal veto:</strong> Directors can veto
              acquisitions, mergers, and spin-offs above a threshold.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 text-primary">•</span>
            <span>
              <strong className="text-foreground">CEO review:</strong> The board can call a
              confidence vote on the CEO, triggering a special election.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 text-primary">•</span>
            <span>
              <strong className="text-foreground">Super-share weight:</strong> Dual-class supershare
              holders carry extra voting power in all board elections.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 text-primary">•</span>
            <span>
              <strong className="text-foreground">Investment authority:</strong> The board sets
              investment thresholds and oversees capital allocation.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 text-primary">•</span>
            <span>
              <strong className="text-foreground">Committee oversight:</strong> Audit, compensation,
              and nomination committees handle specialized governance tasks.
            </span>
          </li>
        </ul>
      </DenseSection>

      {/* ── Board Chair ─────────────────────────────────────────────── */}
      {isDirector && (
        <DenseSection
          title="Board Chair"
          meta={
            boardData.boardChairSeat !== null
              ? `Seat ${(boardData.boardChairSeat ?? 0) + 1}`
              : "Not elected"
          }
        >
          <div className="space-y-3">
            <p className="text-body text-muted">
              The board chair leads meetings, breaks ties, and earns a compensation premium.
              Directors with at least one term served may be elected chair.
            </p>
            <div className="flex flex-wrap gap-2">
              {boardData.board
                .filter((s) => s.directorName)
                .map((seat) => (
                  <button
                    key={seat.seat}
                    type="button"
                    onClick={() => handleElectChair(seat.seat)}
                    className={`rounded-lg border px-3 py-1.5 text-body-sm font-medium transition-colors ${
                      boardData.boardChairSeat === seat.seat
                        ? "border-primary bg-primary/20 text-primary"
                        : "border-card-border hover:bg-muted"
                    }`}
                  >
                    {seat.directorName} (Seat {seat.seat + 1})
                  </button>
                ))}
            </div>
          </div>
        </DenseSection>
      )}

      {/* ── Shareholder Resolutions ─────────────────────────────────── */}
      <DenseSection
        title="Shareholder Resolutions"
        meta={`${boardData.proposals.length} proposals`}
      >
        <div className="space-y-3">
          <p className="text-body text-muted">
            Shareholders with at least 1% ownership can propose binding or advisory resolutions. The
            board must implement passed binding resolutions.
          </p>
          {(isShareholder || isDirector) && (
            <div>
              {!showResolution ? (
                <button
                  type="button"
                  onClick={() => setShowResolution(true)}
                  className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors"
                >
                  Propose Resolution
                </button>
              ) : (
                <div className="space-y-2 rounded-lg border border-card-border bg-card p-3">
                  <select
                    value={resolutionCategory}
                    onChange={(e) => setResolutionCategory(e.target.value)}
                    className="w-full rounded border border-card-border bg-background px-2 py-1.5 text-body"
                  >
                    <option value="dividend">Dividend</option>
                    <option value="governance">Governance</option>
                    <option value="social">Social</option>
                    <option value="environmental">Environmental</option>
                    <option value="executive">Executive</option>
                    <option value="strategic">Strategic</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Title"
                    value={resolutionTitle}
                    onChange={(e) => setResolutionTitle(e.target.value)}
                    className="w-full rounded border border-card-border bg-background px-2 py-1.5 text-body"
                  />
                  <textarea
                    placeholder="Description"
                    value={resolutionDesc}
                    onChange={(e) => setResolutionDesc(e.target.value)}
                    rows={3}
                    className="w-full rounded border border-card-border bg-background px-2 py-1.5 text-body"
                  />
                  <label className="flex items-center gap-2 text-body-sm text-muted">
                    <input
                      type="checkbox"
                      checked={resolutionBinding}
                      onChange={(e) => setResolutionBinding(e.target.checked)}
                    />
                    Binding resolution (requires 66% super-majority)
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleProposeResolution}
                      disabled={submittingResolution}
                      className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
                    >
                      {submittingResolution ? "Proposing..." : "Submit"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowResolution(false)}
                      className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium hover:bg-muted transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {boardData.proposals.length > 0 && (
            <div className="space-y-2">
              {boardData.proposals.map((prop) => (
                <div
                  key={prop.id}
                  className="rounded-lg border border-card-border bg-card p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-body-sm font-medium text-primary">{prop.category}</span>
                      <h4 className="text-body font-medium">{prop.title}</h4>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-body-sm font-medium ${prop.status === "passed" ? "bg-success/20 text-success" : prop.status === "failed" ? "bg-error/20 text-error" : "bg-warning/20 text-warning"}`}
                    >
                      {prop.status}
                      {prop.binding ? " (binding)" : ""}
                    </span>
                  </div>
                  <p className="text-body-sm text-muted">{prop.description}</p>
                  <div className="flex items-center gap-4 text-body-sm text-muted">
                    <span>Yes: {prop.yesVotes}</span>
                    <span>No: {prop.noVotes}</span>
                    <span>Abstain: {prop.abstentions}</span>
                  </div>
                  {prop.status === "open" && isShareholder && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleVoteResolution(prop.id, "yes")}
                        className="rounded border border-success/30 px-2 py-1 text-body-sm text-success hover:bg-success/10 transition-colors"
                      >
                        Vote Yes
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVoteResolution(prop.id, "no")}
                        className="rounded border border-error/30 px-2 py-1 text-body-sm text-error hover:bg-error/10 transition-colors"
                      >
                        Vote No
                      </button>
                      <button
                        type="button"
                        onClick={() => handleVoteResolution(prop.id, "abstain")}
                        className="rounded border border-card-border px-2 py-1 text-body-sm hover:bg-muted transition-colors"
                      >
                        Abstain
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </DenseSection>

      {/* ── Poison Pill & Golden Parachute ──────────────────────────── */}
      {isDirector && (
        <DenseSection title="Defense Mechanisms" meta="Anti-takeover">
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border border-card-border bg-card p-3">
              <div>
                <div className="text-body font-medium">Poison Pill Defense</div>
                <div className="text-body-sm text-muted">
                  Dilutes hostile acquirers who exceed 15% ownership.
                </div>
              </div>
              <button
                type="button"
                onClick={handleAdoptPoisonPill}
                className={`rounded-lg px-3 py-1.5 text-body-sm font-medium transition-colors ${poisonPillActive ? "bg-error/20 text-error border border-error/30" : "bg-primary/10 text-primary border border-primary/30"}`}
              >
                {poisonPillActive ? "Deactivate" : "Activate"}
              </button>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-card-border bg-card p-3">
              <div>
                <div className="text-body font-medium">Golden Parachute</div>
                <div className="text-body-sm text-muted">
                  CEO severance on removal without cause. Protects executive leadership.
                </div>
              </div>
              <button
                type="button"
                onClick={handleToggleGoldenParachute}
                className={`rounded-lg px-3 py-1.5 text-body-sm font-medium transition-colors ${goldenParachute ? "bg-error/20 text-error border border-error/30" : "bg-primary/10 text-primary border border-primary/30"}`}
              >
                {goldenParachute ? "Disable" : "Enable"}
              </button>
            </div>
          </div>
        </DenseSection>
      )}

      {/* ── Board Observers ─────────────────────────────────────────── */}
      {isDirector && (
        <DenseSection title="Board Observers" meta={`${boardData.observers.length} observers`}>
          <div className="space-y-3">
            <p className="text-body text-muted">
              Large shareholders (5%+) may be appointed as non-voting board observers with advisory
              influence.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Name"
                value={observerName}
                onChange={(e) => setObserverName(e.target.value)}
                className="rounded border border-card-border bg-background px-2 py-1.5 text-body flex-1"
              />
              <input
                type="number"
                placeholder="Shares"
                value={observerShares || ""}
                onChange={(e) => setObserverShares(Number(e.target.value))}
                className="rounded border border-card-border bg-background px-2 py-1.5 text-body w-24"
              />
              <button
                type="button"
                onClick={handleAppointObserver}
                disabled={submittingObserver}
                className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
              >
                {submittingObserver ? "Adding..." : "Appoint"}
              </button>
            </div>
            {boardData.observers.length > 0 && (
              <div className="space-y-1">
                {boardData.observers.map((obs) => (
                  <div
                    key={obs.characterId}
                    className="flex items-center justify-between rounded-lg border border-card-border bg-card p-2"
                  >
                    <div className="text-body">
                      {obs.name}{" "}
                      <span className="text-body-sm text-muted">
                        ({formatPercent(obs.ownershipPct * 100)} ownership, influence:{" "}
                        {obs.influence})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveObserver(obs.characterId)}
                      className="rounded border border-error/30 px-2 py-1 text-body-sm text-error hover:bg-error/10 transition-colors"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DenseSection>
      )}

      {/* ── Director Recall ─────────────────────────────────────────── */}
      {isShareholder && (
        <DenseSection title="Director Recall" meta="Shareholder accountability">
          <div className="space-y-3">
            <p className="text-body text-muted">
              Shareholders can petition to recall a director. Requires 10% of shares to petition,
              2/3 majority to recall.
            </p>
            <div className="flex flex-wrap gap-2">
              {boardData.board
                .filter((s) => s.directorName)
                .map((seat) => (
                  <div key={seat.seat} className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handlePetitionRecall(seat.seat)}
                      className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-1.5 text-body-sm font-medium text-warning hover:bg-warning/20 transition-colors"
                    >
                      Petition Recall: {seat.directorName}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleVoteRecall(seat.seat)}
                      className="rounded-lg border border-error/30 bg-error/10 px-2 py-1.5 text-body-sm font-medium text-error hover:bg-error/20 transition-colors"
                    >
                      Vote Yes
                    </button>
                  </div>
                ))}
            </div>
          </div>
        </DenseSection>
      )}

      {/* ── CEO Compensation Review ─────────────────────────────────── */}
      {isDirector && (
        <DenseSection title="CEO Compensation Review" meta="Say on Pay">
          <div className="space-y-3">
            <p className="text-body text-muted">
              Board-recommended CEO salary:{" "}
              <span className="font-medium text-foreground">
                {formatCount(boardData.ceoCompensationRecommendation)}
              </span>
              . Current:{" "}
              <span className="font-medium text-foreground">
                {formatCount(boardData.ceoCompensation)}
              </span>
              .
            </p>
            <div className="flex items-center gap-3">
              <input
                type="number"
                value={ceoSalary}
                onChange={(e) => setCeoSalary(Number(e.target.value))}
                className="rounded border border-card-border bg-background px-2 py-1.5 text-body w-32"
              />
              <button
                type="button"
                onClick={handleApproveCeoComp}
                disabled={submittingCeoComp}
                className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
              >
                {submittingCeoComp ? "Approving..." : "Approve Salary"}
              </button>
            </div>
          </div>
        </DenseSection>
      )}

      {/* ── Audit Report ────────────────────────────────────────────── */}
      <DenseSection
        title="Audit Committee Report"
        meta={`Score: ${boardData.auditScore} (${boardData.auditRiskLevel} risk)`}
      >
        <div className="space-y-2">
          <ul className="space-y-1">
            {boardData.auditFindings.map((finding, i) => (
              <li key={i} className="flex items-start gap-2 text-body text-muted">
                <span className="mt-0.5 text-primary">•</span>
                <span>{finding}</span>
              </li>
            ))}
          </ul>
        </div>
      </DenseSection>

      {/* ── Governance Metrics ──────────────────────────────────────── */}
      <DenseSection title="Governance Metrics" meta={`Rating: ${boardData.governanceRating}`}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-card-border bg-card p-3 text-center">
            <div className="text-body-lg font-bold text-primary">{boardData.boardReputation}</div>
            <div className="text-body-sm text-muted uppercase tracking-wide">Reputation</div>
          </div>
          <div className="rounded-lg border border-card-border bg-card p-3 text-center">
            <div className="text-body-lg font-bold text-foreground">
              {boardData.boardDiversityScore}
            </div>
            <div className="text-body-sm text-muted uppercase tracking-wide">Diversity</div>
          </div>
          <div className="rounded-lg border border-card-border bg-card p-3 text-center">
            <div className="text-body-lg font-bold text-foreground">
              {boardData.boardIndependenceScore}
            </div>
            <div className="text-body-sm text-muted uppercase tracking-wide">Independence</div>
          </div>
          <div className="rounded-lg border border-card-border bg-card p-3 text-center">
            <div className="text-body-lg font-bold text-foreground">
              {boardData.complianceScore}
            </div>
            <div className="text-body-sm text-muted uppercase tracking-wide">Compliance</div>
          </div>
          <div className="rounded-lg border border-card-border bg-card p-3 text-center">
            <div className="text-body-lg font-bold text-foreground">
              {boardData.shareholderEngagement}
            </div>
            <div className="text-body-sm text-muted uppercase tracking-wide">Engagement</div>
          </div>
        </div>
      </DenseSection>

      {/* ── D&O Insurance ───────────────────────────────────────────── */}
      {isDirector && (
        <DenseSection
          title="D&O Insurance"
          meta={`Coverage: ${formatCount(boardData.doInsuranceCoverage)}`}
        >
          <div className="space-y-3">
            <p className="text-body text-muted">
              Directors and Officers liability insurance. Annual cost:{" "}
              {formatCount(boardData.doInsuranceCost)}.
            </p>
            <div className="flex items-center gap-3">
              <input
                type="number"
                value={doCoverage}
                onChange={(e) => setDoCoverage(Number(e.target.value))}
                className="rounded border border-card-border bg-background px-2 py-1.5 text-body w-32"
              />
              <button
                type="button"
                onClick={handlePurchaseInsurance}
                disabled={submittingInsurance}
                className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
              >
                {submittingInsurance ? "Updating..." : "Update Coverage"}
              </button>
            </div>
          </div>
        </DenseSection>
      )}

      {!isShareholder && !isCeo && !isDirector && (
        <div className="rounded-lg border border-card-border bg-card p-6 text-center text-muted">
          <p className="text-body">You must be a shareholder to participate in board elections.</p>
        </div>
      )}
    </div>
  );
}
