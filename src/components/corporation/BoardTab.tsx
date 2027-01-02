"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";

import type { CorporationDetail } from "./CorporationPageTypes";
import { Toast } from "@/components/ui/Toast";
import { Tooltip } from "@/components/ui/Tooltip";
import type { ToastVariant } from "@/components/ui/Toast";
import { fetchJson } from "@/lib/observability/fetchJson";
import { formatScore } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";
import { boardModeEffects, resolveBoardMode } from "@/lib/corporations/board/boardMode";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { useCorpMoney } from "./dense/DenseKit";
import { TEXT_TONE, gradeTone } from "./dense/InlineViz";
import { useBoardFormState } from "./useBoardFormState";
import BoardSeatsSection from "./board/BoardSeatsSection";
import BoardElectionsSection from "./board/BoardElectionsSection";
import BoardAgendaSection from "./board/BoardAgendaSection";
import BoardMetricsSection from "./board/BoardMetricsSection";
import BoardControlsSection from "./board/BoardControlsSection";
import BoardCeoSection, { type CeoVoteState } from "./board/BoardCeoSection";
import {
  auditRiskTextTone,
  extractMaterialAuditFindings,
  normalizeAuditRiskLevel,
  type BoardData,
  type BoardElectionHolder,
} from "./board/types";

interface BoardTabProps {
  corporation: CorporationDetail;
  corpId: string;
  isCeo: boolean;
  myCharacterId: string | null;
  onRefresh: () => void;
  /** Deep-link target for the sub-tab (used by the CEO pay route hint). */
  initialSubTab?: BoardSubTab;
}

export type BoardSubTab = "seats" | "ceo" | "agenda" | "audit" | "director";

export default function BoardTab({
  corporation,
  corpId,
  isCeo,
  myCharacterId,
  onRefresh,
  initialSubTab,
}: BoardTabProps) {
  const t = useTranslations("corporations.board");
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);

  const [boardData, setBoardData] = useState<BoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<BoardSubTab>(initialSubTab ?? "seats");
  const [runningFor, setRunningFor] = useState<number | null>(null);
  const [votingFor, setVotingFor] = useState<string | null>(null);
  const [withdrawingCandidacy, setWithdrawingCandidacy] = useState(false);
  const [votingChair, setVotingChair] = useState(false);
  const [ceoVotes, setCeoVotes] = useState<CeoVoteState | null>(null);
  const [ceoVoteLoading, setCeoVoteLoading] = useState(false);
  const [interimCharacterId, setInterimCharacterId] = useState("");

  const form = useBoardFormState();
  const {
    setAgendaForm,
    setCeoCompForm,
    setDefenseForm,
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
    agendaWvrMultiplier,
    agendaBoardMode,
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
    selectedObserverId,
    setSelectedObserverId,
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
      setCeoCompForm((f) => ({ ...f, salary: data.ceoCompensation || f.salary }));
      setDefenseForm((f) => ({
        ...f,
        poisonPill: data.poisonPillActive === true,
        goldenParachute: data.goldenParachuteEnabled === true,
        doCoverage: data.doInsuranceCoverage || f.doCoverage,
      }));
    } catch {
      setToast({ message: tRef.current("loadError"), variant: "error" });
    } finally {
      setLoading(false);
    }
  }, [corpId, setAgendaForm, setCeoCompForm, setDefenseForm]);

  const fetchCeoVotes = useCallback(async () => {
    try {
      const data = await fetchJson<Partial<CeoVoteState>>(`/api/corporations/${corpId}/ceo/vote`, {
        feature: "corp-ceo-vote",
      });
      setCeoVotes({
        tallies: Array.isArray(data.tallies) ? data.tallies : [],
        myVote: data.myVote ?? null,
        totalVotes: data.totalVotes,
        pendingCeoCharacterId: data.pendingCeoCharacterId,
        ceoCharacterId: data.ceoCharacterId,
        ceoVacant: data.ceoVacant,
        ceoInterim: data.ceoInterim,
        ceoVoteOpenedTurn: data.ceoVoteOpenedTurn ?? null,
        ceoVoteMinTurns: data.ceoVoteMinTurns,
        canAppointInterim: data.canAppointInterim,
      });
    } catch {
      // The rest of the board tab still works if the CEO tally fails to load.
    }
  }, [corpId]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (cancelled) return;
      await Promise.all([fetchBoard(), fetchCeoVotes()]);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [fetchBoard, fetchCeoVotes]);

  async function postBoardAction(
    payload: Record<string, unknown>,
    options?: {
      onSuccess?: (data: { message?: string }) => void;
      refreshCorp?: boolean;
    }
  ): Promise<boolean> {
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      if (res.ok) {
        if (data.message) setToast({ message: data.message, variant: "success" });
        options?.onSuccess?.(data);
        void fetchBoard();
        if (options?.refreshCorp) onRefresh();
        return true;
      }
      setToast({ message: data.error || t("actionFailed"), variant: "error" });
      return false;
    } catch {
      setToast({ message: t("networkError"), variant: "error" });
      return false;
    }
  }

  async function handleRunForSeat(seat: number) {
    setRunningFor(seat);
    await postBoardAction({ action: "run_for_seat", seat });
    setRunningFor(null);
  }

  async function handleVote(seat: number, candidateId: string) {
    setVotingFor(`${seat}-${candidateId}`);
    await postBoardAction({ action: "vote", candidateId, seat });
    setVotingFor(null);
  }

  async function handleOppose(seat: number, candidateId: string) {
    setVotingFor(`${seat}-${candidateId}-oppose`);
    await postBoardAction({ action: "oppose", candidateId, seat });
    setVotingFor(null);
  }

  async function handleCancelVote(seat: number) {
    setVotingFor(`${seat}-cancel`);
    await postBoardAction({ action: "cancel_vote", seat });
    setVotingFor(null);
  }

  async function handleWithdrawCandidacy() {
    setWithdrawingCandidacy(true);
    await postBoardAction({ action: "withdraw_candidacy" });
    setWithdrawingCandidacy(false);
  }

  async function handleResign(seat: number) {
    await postBoardAction({ action: "resign", seat }, { refreshCorp: true });
  }

  async function handleProposeAgenda() {
    if (!agendaTitle.trim() || !agendaDesc.trim()) {
      setToast({ message: t("agendaRequired"), variant: "error" });
      return;
    }
    setProposing(true);
    const payload: Record<string, unknown> = {
      action: "propose_agenda",
      type: agendaType,
      title: agendaTitle,
      description: agendaDesc,
    };
    if (agendaType === "voting_structure_change") {
      payload.superShareMultiplier =
        agendaWvrMultiplier === "single" ? null : Number(agendaWvrMultiplier);
    }
    if (agendaType === "board_mode_change") {
      payload.targetBoardMode = agendaBoardMode;
    }
    await postBoardAction(payload, {
      onSuccess: () => {
        setShowPropose(false);
        setAgendaTitle("");
        setAgendaDesc("");
      },
    });
    setProposing(false);
  }

  async function handleVoteStructureConsent(vote: "yes" | "no") {
    await postBoardAction({ action: "vote_structure_consent", vote });
  }

  async function handleVoteAgenda(agendaId: string, vote: "yes" | "no" | "abstain") {
    await postBoardAction({ action: "vote_agenda", agendaId, vote });
  }

  async function handleApproveDividend() {
    setSubmittingDividend(true);
    await postBoardAction(
      { action: "approve_dividend", rate: dividendRate },
      { refreshCorp: true }
    );
    setSubmittingDividend(false);
  }

  async function handleVoteChair(seat: number) {
    if (votingChair) return;
    setVotingChair(true);
    await postBoardAction({ action: "elect_chair", seat });
    setVotingChair(false);
  }

  async function handleProposeResolution() {
    if (!resolutionTitle.trim() || !resolutionDesc.trim()) {
      setToast({ message: t("agendaRequired"), variant: "error" });
      return;
    }
    setSubmittingResolution(true);
    await postBoardAction(
      {
        action: "propose_resolution",
        title: resolutionTitle,
        description: resolutionDesc,
        category: resolutionCategory,
        binding: resolutionBinding,
      },
      {
        onSuccess: () => {
          setShowResolution(false);
          setResolutionTitle("");
          setResolutionDesc("");
        },
      }
    );
    setSubmittingResolution(false);
  }

  async function handleVoteResolution(resolutionId: string, vote: "yes" | "no" | "abstain") {
    await postBoardAction({ action: "vote_resolution", resolutionId, vote });
  }

  async function handleTogglePoisonPill() {
    const next = !poisonPillActive;
    await postBoardAction(
      { action: poisonPillActive ? "remove_poison_pill" : "adopt_poison_pill" },
      { onSuccess: () => setPoisonPillActive(next) }
    );
  }

  async function handleToggleGoldenParachute() {
    const next = !goldenParachute;
    await postBoardAction(
      {
        action: goldenParachute ? "disable_golden_parachute" : "enable_golden_parachute",
      },
      { onSuccess: () => setGoldenParachute(next) }
    );
  }

  async function handleOpenRemovalVote(seat: number) {
    await postBoardAction({ action: "petition_recall", seat });
  }

  async function handleVoteRemoval(seat: number, vote: "yes" | "no") {
    await postBoardAction({ action: "vote_recall", seat, vote });
  }

  async function handleAppointObserver(holder: BoardElectionHolder) {
    setSubmittingObserver(true);
    await postBoardAction(
      {
        action: "appoint_observer",
        characterId: holder.id,
        name: holder.name,
        shares: holder.shares,
      },
      {
        onSuccess: () => {
          setSelectedObserverId("");
        },
      }
    );
    setSubmittingObserver(false);
  }

  async function handleRemoveObserver(characterId: string) {
    await postBoardAction({ action: "remove_observer", characterId });
  }

  async function handleApproveCeoComp() {
    setSubmittingCeoComp(true);
    await postBoardAction({ action: "approve_ceo_compensation", salary: ceoSalary });
    setSubmittingCeoComp(false);
  }

  async function handlePurchaseInsurance() {
    setSubmittingInsurance(true);
    await postBoardAction({ action: "purchase_do_insurance", coverageAmount: doCoverage });
    setSubmittingInsurance(false);
  }

  async function handleCeoVote(candidateCharacterId: string) {
    setCeoVoteLoading(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/ceo/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateCharacterId }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) {
        setToast({ message: t("ceoVoteRecorded"), variant: "success" });
        await fetchCeoVotes();
        void fetchBoard();
        onRefresh();
      } else {
        setToast({ message: data.error || t("actionFailed"), variant: "error" });
      }
    } catch {
      setToast({ message: t("networkError"), variant: "error" });
    } finally {
      setCeoVoteLoading(false);
    }
  }

  async function handleWithdrawCeoVote() {
    setCeoVoteLoading(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/ceo/vote`, { method: "DELETE" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) {
        setToast({ message: t("ceoVoteWithdrawn"), variant: "success" });
        await fetchCeoVotes();
        void fetchBoard();
        onRefresh();
      } else {
        setToast({ message: data.error || t("actionFailed"), variant: "error" });
      }
    } catch {
      setToast({ message: t("networkError"), variant: "error" });
    } finally {
      setCeoVoteLoading(false);
    }
  }

  async function handleAppointInterim() {
    if (!interimCharacterId) {
      setToast({ message: t("ceoSelectFirst"), variant: "error" });
      return;
    }
    setCeoVoteLoading(true);
    const ok = await postBoardAction(
      { action: "appoint_interim_ceo", characterId: interimCharacterId },
      { refreshCorp: true }
    );
    if (ok) {
      setInterimCharacterId("");
      await fetchCeoVotes();
    }
    setCeoVoteLoading(false);
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-lg bg-card" />
        <div className="h-48 animate-pulse rounded-lg bg-card" />
      </div>
    );
  }

  if (!boardData) {
    return <p className="py-2 text-body-sm text-muted">{t("loadError")}</p>;
  }

  const effectiveBoardMode = resolveBoardMode(boardData.boardMode ?? corporation.boardMode);
  if (effectiveBoardMode === "none") {
    const isPublicCorp = (corporation.publicFloat ?? 0) > 0;
    const fx = boardModeEffects({ mode: "none", isPublic: isPublicCorp });
    return (
      <div className="space-y-4">
        {toast && (
          <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} />
        )}
        <section className="rounded-xl border border-card-border bg-card p-6 space-y-2">
          <h3 className="text-body-lg font-semibold text-foreground">
            No board (direct CEO control)
          </h3>
          <p className="text-body-sm text-muted">{fx.summary}</p>
          {isPublicCorp && (
            <p className="text-caption text-warning">
              Public company without a board: regulators may flag governance concerns.
            </p>
          )}
          {isCeo && (
            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                onClick={() =>
                  void postBoardAction(
                    { action: "change_board_mode", boardMode: "simplified" },
                    { refreshCorp: true }
                  )
                }
                className="rounded-lg border border-card-border bg-background px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
              >
                Enable Simplified (3 seats)
              </button>
              <button
                type="button"
                onClick={() =>
                  void postBoardAction(
                    { action: "change_board_mode", boardMode: "full" },
                    { refreshCorp: true }
                  )
                }
                className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90"
              >
                Enable Full board (up to 5 seats)
              </button>
            </div>
          )}
        </section>
      </div>
    );
  }

  const myShareholder = corporation.shareholders.find((sh) => sh.characterId === myCharacterId);
  const canVote = boardData.canVote === true;
  const isShareholder = (!!myShareholder && myShareholder.shares > 0) || canVote;
  const isDirector =
    myCharacterId != null && boardData.board.some((s) => s.directorCharacterId === myCharacterId);
  const isBoardChair =
    isDirector &&
    myCharacterId != null &&
    boardData.boardChairSeat != null &&
    boardData.board.some(
      (s) => s.seat === boardData.boardChairSeat && s.directorCharacterId === myCharacterId
    );

  const filledSeats = boardData.board.filter((s) => Boolean(s.directorName)).length;
  const ballots = boardData.ballots ?? [];
  const declaredCandidates = ballots.reduce((sum, b) => sum + b.candidates.length, 0);
  const pendingItems =
    boardData.agenda.filter((a) => a.status === "pending").length +
    boardData.proposals.filter((p) => p.status === "open").length;
  const materialFindings = extractMaterialAuditFindings(boardData.auditFindings);
  const normalizedRisk = normalizeAuditRiskLevel(boardData.auditRiskLevel);
  const riskLabelText =
    normalizedRisk === "low"
      ? t("riskLow")
      : normalizedRisk === "medium"
        ? t("riskMedium")
        : normalizedRisk === "high"
          ? t("riskHigh")
          : t("riskCritical");

  const currentTab: BoardSubTab =
    activeSubTab === "director" && !isBoardChair ? "seats" : activeSubTab;
  const ratingTone = TEXT_TONE[gradeTone(boardData.governanceRating)];
  const priceTone =
    boardData.sharePriceInfluence > 1.0005
      ? "text-success"
      : boardData.sharePriceInfluence < 0.9995
        ? "text-error"
        : "text-foreground";

  const currentDividendRate = corporation.dividendRate ?? 0;
  const totalShares = corporation.totalShares ?? 0;

  const tabs: Array<{ id: BoardSubTab; label: string; count?: number }> = [
    { id: "seats", label: t("tabSeats"), count: declaredCandidates || undefined },
    { id: "ceo", label: t("tabCeo"), count: ceoVotes?.totalVotes || undefined },
    { id: "agenda", label: t("tabAgenda"), count: pendingItems || undefined },
    { id: "audit", label: t("tabAudit") },
    ...(isBoardChair ? [{ id: "director" as const, label: t("tabDirector") }] : []),
  ];

  return (
    <div className="space-y-6">
      {toast && (
        <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} />
      )}

      {/* Compact 4-column governance ledger strip */}
      <div className="grid grid-cols-2 border-y border-card-border md:grid-cols-4 md:divide-x md:divide-card-border/60">
        <div className="py-3 pr-4">
          <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
            {t("summarySeats")}
          </div>
          <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
            {filledSeats} / {boardData.seatCount}
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {boardData.upForElection.length > 0
              ? t("summarySeatsOpen", { count: boardData.upForElection.length })
              : boardData.nextElectionTurn != null
                ? t("summarySeatsNext", { turn: boardData.nextElectionTurn })
                : t("summaryAllSeated")}
          </div>
        </div>

        <div className="py-3 pl-3 md:px-4">
          <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
            {t("summaryGovernance")}
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className={`font-mono text-body-lg font-semibold tabular-nums ${ratingTone}`}>
              {boardData.governanceRating}
            </span>
            <span className="font-mono text-body-sm tabular-nums text-muted">
              {t("summaryEffShort", { score: boardData.effectiveness.overallScore })}
            </span>
          </div>
          <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
            {t("summaryReputation", { score: boardData.boardReputation })}
          </div>
          {(boardData.boardScandals ?? 0) > 0 && (
            <div className="mt-0.5 text-body-sm text-danger">
              {t("summaryScandals", { count: boardData.boardScandals ?? 0 })}
            </div>
          )}
        </div>

        <div className="border-t border-card-border/60 py-3 pr-4 md:border-t-0 md:px-4">
          <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
            {t("summaryAudit")}
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span
              className={`font-mono text-body-lg font-semibold tabular-nums ${auditRiskTextTone(
                boardData.auditRiskLevel
              )}`}
            >
              {boardData.auditScore}
            </span>
            <span className="text-body-sm text-muted">/ 100 · {riskLabelText}</span>
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {materialFindings.length === 0
              ? t("summaryFindingsNone")
              : t("summaryFindings", { count: materialFindings.length })}
          </div>
        </div>

        <div className="border-t border-card-border/60 py-3 pl-3 md:border-t-0 md:pl-4">
          <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
            {t("summaryPriceImpact")}
          </div>
          <div className={`mt-1 font-mono text-body-lg font-semibold tabular-nums ${priceTone}`}>
            {formatScore(boardData.sharePriceInfluence, 3)}x
          </div>
          <div className="mt-0.5 text-body-sm text-muted">{t("summaryPriceHint")}</div>
        </div>
      </div>

      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label={t("tabsAria")} className={`${PILL_TRACK} flex-wrap`}>
          {tabs.map((tab) => {
            const active = currentTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveSubTab(tab.id)}
                className={`inline-flex h-7 items-center gap-1.5 px-3 text-body-sm ${pillClass(
                  active
                )}`}
              >
                <span>{tab.label}</span>
                {tab.count != null && (
                  <span
                    className={`font-mono text-body-sm tabular-nums ${
                      active ? "text-primary-foreground/85" : "text-muted"
                    }`}
                  >
                    ({tab.count})
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <Tooltip content={boardHelp("overview")} label={t("tabsAria")} />
      </div>

      {currentTab === "seats" && (
        <div className="space-y-6">
          <BoardSeatsSection
            board={boardData.board}
            seatCount={boardData.seatCount}
            upForElection={boardData.upForElection}
            ballots={ballots}
            boardChairSeat={boardData.boardChairSeat}
            boardChairTermEndTurn={boardData.boardChairTermEndTurn ?? null}
            chairVoteTally={boardData.chairVoteTally ?? {}}
            myChairVote={boardData.myChairVote ?? null}
            canVoteChair={boardData.canVoteChair === true}
            votingChair={votingChair}
            onVoteChair={(seat) => void handleVoteChair(seat)}
            canVote={canVote}
            isShareholder={isShareholder}
            myCharacterId={myCharacterId}
            currentTurn={boardData.currentTurn}
            boardChairVoteResolvesTurn={boardData.boardChairVoteResolvesTurn ?? null}
            removalVote={boardData.removalVote ?? null}
            removalCooldownTurnsRemaining={boardData.removalCooldownTurnsRemaining ?? 0}
            canOpenRemovalVote={boardData.canOpenRemovalVote === true}
            runningFor={runningFor}
            withdrawingCandidacy={withdrawingCandidacy}
            money={money}
            onRun={(seat) => void handleRunForSeat(seat)}
            onWithdrawCandidacy={() => void handleWithdrawCandidacy()}
            onResign={(seat) => void handleResign(seat)}
            onOpenRemovalVote={(seat) => void handleOpenRemovalVote(seat)}
            onVoteRemoval={(seat, vote) => void handleVoteRemoval(seat, vote)}
          />
          <BoardElectionsSection
            upForElection={boardData.upForElection}
            nextElectionTurn={boardData.nextElectionTurn ?? null}
            currentTurn={boardData.currentTurn}
            ballots={ballots}
            holders={boardData.holders ?? []}
            canVote={canVote}
            myElectionVotes={boardData.myElectionVotes}
            myElectionOppositions={boardData.myElectionOppositions}
            nppVoteStats={boardData.nppVoteStats}
            votingFor={votingFor}
            onVote={(seat, candidateId) => void handleVote(seat, candidateId)}
            onOppose={(seat, candidateId) => void handleOppose(seat, candidateId)}
            onCancelVote={(seat) => void handleCancelVote(seat)}
          />
        </div>
      )}

      {currentTab === "ceo" && (
        <BoardCeoSection
          corporation={corporation}
          myCharacterId={myCharacterId}
          isDirector={isDirector}
          ceoVotes={ceoVotes}
          currentTurn={boardData.currentTurn}
          loading={ceoVoteLoading}
          interimCharacterId={interimCharacterId}
          onInterimCharacterChange={setInterimCharacterId}
          onVoteCeo={(characterId) => void handleCeoVote(characterId)}
          onWithdrawCeoVote={() => void handleWithdrawCeoVote()}
          onAppointInterim={() => void handleAppointInterim()}
        />
      )}

      {currentTab === "agenda" && (
        <BoardAgendaSection
          agenda={boardData.agenda}
          currentTurn={boardData.currentTurn}
          proposals={boardData.proposals}
          myResolutionVotes={boardData.myResolutionVotes ?? {}}
          isDirector={isDirector}
          isShareholder={isShareholder}
          showPropose={showPropose}
          setShowPropose={setShowPropose}
          agendaType={agendaType}
          setAgendaType={setAgendaType}
          agendaTitle={agendaTitle}
          setAgendaTitle={setAgendaTitle}
          agendaDesc={agendaDesc}
          setAgendaDesc={setAgendaDesc}
          agendaWvrMultiplier={agendaWvrMultiplier}
          setAgendaWvrMultiplier={form.setAgendaWvrMultiplier}
          agendaBoardMode={agendaBoardMode}
          setAgendaBoardMode={form.setAgendaBoardMode}
          proposing={proposing}
          onProposeAgenda={() => void handleProposeAgenda()}
          onVoteAgenda={(id, vote) => void handleVoteAgenda(id, vote)}
          votingStructureConsent={boardData.votingStructureConsent ?? null}
          onVoteStructureConsent={(vote) => void handleVoteStructureConsent(vote)}
          showResolution={showResolution}
          setShowResolution={setShowResolution}
          resolutionTitle={resolutionTitle}
          setResolutionTitle={setResolutionTitle}
          resolutionDesc={resolutionDesc}
          setResolutionDesc={setResolutionDesc}
          resolutionCategory={resolutionCategory}
          setResolutionCategory={setResolutionCategory}
          resolutionBinding={resolutionBinding}
          setResolutionBinding={setResolutionBinding}
          submittingResolution={submittingResolution}
          onProposeResolution={() => void handleProposeResolution()}
          onVoteResolution={(id, vote) => void handleVoteResolution(id, vote)}
        />
      )}

      {currentTab === "audit" && (
        <BoardMetricsSection
          boardData={boardData}
          currentDividendRate={currentDividendRate}
          poisonPillActive={poisonPillActive}
          goldenParachute={goldenParachute}
          money={money}
        />
      )}

      {currentTab === "director" && isBoardChair && (
        <BoardControlsSection
          boardData={boardData}
          currentDividendRate={currentDividendRate}
          totalShares={totalShares}
          money={money}
          dividendRate={dividendRate}
          setDividendRate={setDividendRate}
          submittingDividend={submittingDividend}
          onApproveDividend={() => void handleApproveDividend()}
          ceoSalary={ceoSalary}
          setCeoSalary={setCeoSalary}
          submittingCeoComp={submittingCeoComp}
          onApproveCeoComp={() => void handleApproveCeoComp()}
          poisonPillActive={poisonPillActive}
          onTogglePoisonPill={() => void handleTogglePoisonPill()}
          goldenParachute={goldenParachute}
          onToggleGoldenParachute={() => void handleToggleGoldenParachute()}
          doCoverage={doCoverage}
          setDoCoverage={setDoCoverage}
          submittingInsurance={submittingInsurance}
          onPurchaseInsurance={() => void handlePurchaseInsurance()}
          selectedObserverId={selectedObserverId}
          setSelectedObserverId={setSelectedObserverId}
          submittingObserver={submittingObserver}
          onAppointObserver={(holder) => void handleAppointObserver(holder)}
          onRemoveObserver={(cid) => void handleRemoveObserver(cid)}
        />
      )}
    </div>
  );
}
