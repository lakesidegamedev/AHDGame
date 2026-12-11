"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";

import type { CorporationDetail } from "./CorporationPageTypes";
import { Toast, Tooltip } from "@/components/ui";
import type { ToastVariant } from "@/components/ui/Toast";
import { fetchJson } from "@/lib/observability/fetchJson";
import { formatScore } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { useCorpMoney } from "./dense/DenseKit";
import { Meter, TEXT_TONE, gradeTone } from "./dense/InlineViz";
import { useBoardFormState } from "./useBoardFormState";
import BoardSeatsSection from "./board/BoardSeatsSection";
import BoardElectionsSection from "./board/BoardElectionsSection";
import BoardAgendaSection from "./board/BoardAgendaSection";
import BoardMetricsSection from "./board/BoardMetricsSection";
import BoardControlsSection from "./board/BoardControlsSection";
import type { BoardData } from "./board/types";

interface BoardTabProps {
  corporation: CorporationDetail;
  corpId: string;
  isCeo: boolean;
  myCharacterId: string | null;
  onRefresh: () => void;
}

type BoardSubTab = "seats" | "agenda" | "audit" | "director";

function riskBadgeTone(riskLevel: string): string {
  switch (riskLevel) {
    case "low":
      return "text-success";
    case "moderate":
      return "text-warning";
    default:
      return "text-error";
  }
}

export default function BoardTab({ corporation, corpId, myCharacterId, onRefresh }: BoardTabProps) {
  const t = useTranslations("corporations.board");
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);

  const [boardData, setBoardData] = useState<BoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<BoardSubTab>("seats");
  const [runningFor, setRunningFor] = useState<number | null>(null);
  const [votingFor, setVotingFor] = useState<string | null>(null);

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

  async function handleResign(seat: number) {
    await postBoardAction({ action: "resign", seat }, { refreshCorp: true });
  }

  async function handleProposeAgenda() {
    if (!agendaTitle.trim() || !agendaDesc.trim()) {
      setToast({ message: t("agendaRequired"), variant: "error" });
      return;
    }
    setProposing(true);
    await postBoardAction(
      {
        action: "propose_agenda",
        type: agendaType,
        title: agendaTitle,
        description: agendaDesc,
      },
      {
        onSuccess: () => {
          setShowPropose(false);
          setAgendaTitle("");
          setAgendaDesc("");
        },
      }
    );
    setProposing(false);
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

  async function handleElectChair(seat: number) {
    await postBoardAction({ action: "elect_chair", seat });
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

  async function handlePetitionRecall(seat: number) {
    await postBoardAction({ action: "petition_recall", seat });
  }

  async function handleVoteRecall(seat: number) {
    await postBoardAction({ action: "vote_recall", seat, vote: "yes" });
  }

  async function handleAppointObserver() {
    if (!observerName.trim() || observerShares <= 0) {
      setToast({ message: t("observerRequired"), variant: "error" });
      return;
    }
    setSubmittingObserver(true);
    await postBoardAction(
      {
        action: "appoint_observer",
        characterId: myCharacterId ?? "",
        name: observerName,
        shares: observerShares,
      },
      {
        onSuccess: () => {
          setObserverName("");
          setObserverShares(0);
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

  const myShareholder = corporation.shareholders.find((sh) => sh.characterId === myCharacterId);
  const canVote = boardData.canVote === true;
  const isShareholder = (!!myShareholder && myShareholder.shares > 0) || canVote;
  const isDirector = boardData.board.some((s) => s.directorCharacterId === myCharacterId);

  const filledSeats = boardData.board.filter((s) => Boolean(s.directorName)).length;
  const ballots = boardData.ballots ?? [];
  const declaredCandidates = ballots.reduce((sum, b) => sum + b.candidates.length, 0);
  const pendingItems =
    boardData.agenda.filter((a) => a.status === "pending").length +
    boardData.proposals.filter((p) => p.status === "open").length;

  const currentTab: BoardSubTab =
    activeSubTab === "director" && !isDirector ? "seats" : activeSubTab;
  const ratingTone = TEXT_TONE[gradeTone(boardData.governanceRating)];
  const priceTone =
    boardData.sharePriceInfluence > 1.0005
      ? "text-success"
      : boardData.sharePriceInfluence < 0.9995
        ? "text-error"
        : "text-foreground";

  const tabs: Array<{ id: BoardSubTab; label: string; count?: number }> = [
    { id: "seats", label: t("tabSeats"), count: declaredCandidates || undefined },
    { id: "agenda", label: t("tabAgenda"), count: pendingItems || undefined },
    { id: "audit", label: t("tabAudit") },
    ...(isDirector ? [{ id: "director" as const, label: t("tabDirector") }] : []),
  ];

  return (
    <div className="space-y-6">
      {toast && (
        <Toast message={toast.message} variant={toast.variant} onClose={() => setToast(null)} />
      )}

      {/* Compact governance ledger strip */}
      <div className="grid grid-cols-2 border-y border-card-border md:grid-cols-5 md:divide-x md:divide-card-border/60">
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
          <div className={`mt-1 font-mono text-body-lg font-semibold tabular-nums ${ratingTone}`}>
            {boardData.governanceRating}
          </div>
          <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
            {t("summaryReputation", { score: boardData.boardReputation })}
          </div>
        </div>

        <div className="border-t border-card-border/60 py-3 pr-4 md:border-t-0 md:px-4">
          <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
            {t("summaryEffectiveness")}
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {boardData.effectiveness.overallScore}
            </span>
            <Meter pct={boardData.effectiveness.overallScore} className="w-12" />
          </div>
          <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
            {t("summaryEffDetail", {
              attendance: boardData.effectiveness.attendance,
              speed: boardData.effectiveness.decisionSpeed,
            })}
          </div>
        </div>

        <div className="border-t border-card-border/60 py-3 pl-3 md:border-t-0 md:px-4">
          <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
            {t("summaryAudit")}
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={`font-mono text-body-lg font-semibold tabular-nums ${riskBadgeTone(
                boardData.auditRiskLevel
              )}`}
            >
              {boardData.auditScore}
            </span>
            <span className="text-body-sm text-muted">/ 100</span>
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {boardData.auditFindings.length === 0
              ? t("summaryFindingsNone")
              : t("summaryFindings", { count: boardData.auditFindings.length })}
          </div>
        </div>

        <div className="col-span-2 border-t border-card-border/60 py-3 md:col-span-1 md:border-t-0 md:pl-4">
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
            canVote={canVote}
            isShareholder={isShareholder}
            myCharacterId={myCharacterId}
            runningFor={runningFor}
            money={money}
            onRun={(seat) => void handleRunForSeat(seat)}
            onResign={(seat) => void handleResign(seat)}
            onPetitionRecall={(seat) => void handlePetitionRecall(seat)}
            onVoteRecall={(seat) => void handleVoteRecall(seat)}
          />
          <BoardElectionsSection
            upForElection={boardData.upForElection}
            nextElectionTurn={boardData.nextElectionTurn ?? null}
            currentTurn={boardData.currentTurn}
            ballots={ballots}
            holders={boardData.holders ?? []}
            canVote={canVote}
            nppVoteStats={boardData.nppVoteStats}
            votingFor={votingFor}
            onVote={(seat, candidateId) => void handleVote(seat, candidateId)}
          />
        </div>
      )}

      {currentTab === "agenda" && (
        <BoardAgendaSection
          agenda={boardData.agenda}
          proposals={boardData.proposals}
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
          proposing={proposing}
          onProposeAgenda={() => void handleProposeAgenda()}
          onVoteAgenda={(id, vote) => void handleVoteAgenda(id, vote)}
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
          poisonPillActive={poisonPillActive}
          goldenParachute={goldenParachute}
          money={money}
        />
      )}

      {currentTab === "director" && isDirector && (
        <BoardControlsSection
          boardData={boardData}
          money={money}
          dividendRate={dividendRate}
          setDividendRate={setDividendRate}
          submittingDividend={submittingDividend}
          onApproveDividend={() => void handleApproveDividend()}
          onElectChair={(seat) => void handleElectChair(seat)}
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
          observerName={observerName}
          setObserverName={setObserverName}
          observerShares={observerShares}
          setObserverShares={setObserverShares}
          submittingObserver={submittingObserver}
          onAppointObserver={() => void handleAppointObserver()}
          onRemoveObserver={(cid) => void handleRemoveObserver(cid)}
        />
      )}
    </div>
  );
}
