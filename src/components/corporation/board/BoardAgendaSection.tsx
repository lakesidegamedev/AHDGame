"use client";

import { useTranslations } from "next-intl";

import { formatCount } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";
import {
  BOARD_VOTE_MIN_TURNS,
  boardVoteResolvesTurn,
  boardVoteTurnsRemaining,
} from "@/lib/corporations/board/voteRules";
import { DenseSection, SmallButton } from "../dense/DenseKit";
import {
  BOARD_INPUT_CLASS,
  type BoardAgendaItem,
  type BoardVotingStructureConsent,
  type ShareholderResolution,
} from "./types";

interface BoardAgendaSectionProps {
  agenda: BoardAgendaItem[];
  currentTurn: number;
  proposals: ShareholderResolution[];
  myResolutionVotes: Record<string, "yes" | "no" | "abstain">;
  isDirector: boolean;
  isShareholder: boolean;
  showPropose: boolean;
  setShowPropose: (open: boolean) => void;
  agendaType: string;
  setAgendaType: (val: string) => void;
  agendaTitle: string;
  setAgendaTitle: (val: string) => void;
  agendaDesc: string;
  setAgendaDesc: (val: string) => void;
  agendaWvrMultiplier: string;
  setAgendaWvrMultiplier: (val: string) => void;
  agendaBoardMode?: "none" | "simplified" | "full";
  setAgendaBoardMode?: (val: "none" | "simplified" | "full") => void;
  proposing: boolean;
  onProposeAgenda: () => void;
  onVoteAgenda: (agendaId: string, vote: "yes" | "no" | "abstain") => void;
  votingStructureConsent: BoardVotingStructureConsent | null;
  onVoteStructureConsent: (vote: "yes" | "no") => void;
  showResolution: boolean;
  setShowResolution: (open: boolean) => void;
  resolutionTitle: string;
  setResolutionTitle: (val: string) => void;
  resolutionDesc: string;
  setResolutionDesc: (val: string) => void;
  resolutionCategory: string;
  setResolutionCategory: (val: string) => void;
  resolutionBinding: boolean;
  setResolutionBinding: (val: boolean) => void;
  submittingResolution: boolean;
  onProposeResolution: () => void;
  onVoteResolution: (resolutionId: string, vote: "yes" | "no" | "abstain") => void;
}

function statusTextTone(status: string): string {
  if (status === "approved" || status === "passed") return "text-success";
  if (status === "rejected" || status === "failed") return "text-error";
  return "text-warning";
}

export default function BoardAgendaSection({
  agenda,
  currentTurn,
  proposals,
  myResolutionVotes,
  isDirector,
  isShareholder,
  showPropose,
  setShowPropose,
  agendaType,
  setAgendaType,
  agendaTitle,
  setAgendaTitle,
  agendaDesc,
  setAgendaDesc,
  agendaWvrMultiplier,
  setAgendaWvrMultiplier,
  agendaBoardMode = "simplified",
  setAgendaBoardMode,
  proposing,
  onProposeAgenda,
  onVoteAgenda,
  votingStructureConsent,
  onVoteStructureConsent,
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
  onProposeResolution,
  onVoteResolution,
}: BoardAgendaSectionProps) {
  const t = useTranslations("corporations.board");

  const canPropose = isDirector || isShareholder;

  function agendaVoteTiming(proposedTurn: number, minTurns: number): string {
    const turnsRemaining = boardVoteTurnsRemaining(proposedTurn, currentTurn, minTurns);
    if (turnsRemaining > 0) return t("boardVoteClosesIn", { turns: turnsRemaining });
    const resolvesTurn = boardVoteResolvesTurn(proposedTurn, minTurns);
    return resolvesTurn != null ? t("boardVoteClosesAt", { turn: resolvesTurn }) : "";
  }

  function agendaProposerLabel(item: BoardAgendaItem): string {
    const name = item.proposedByName?.trim();
    const seatLabel =
      item.proposedBySeat != null ? t("seatLabel", { seat: item.proposedBySeat + 1 }) : null;
    if (name && seatLabel) return `${name} (${seatLabel})`;
    if (name) return name;
    return seatLabel ?? t("proposerUnknown");
  }

  function agendaTypeLabel(type: string): string {
    switch (type) {
      case "dividend_change":
        return t("typeDividendChange");
      case "major_acquisition":
        return t("typeMajorAcquisition");
      case "major_sale":
        return t("typeMajorSale");
      case "ceo_confidence":
        return t("typeCeoConfidence");
      case "policy_change":
        return t("typePolicyChange");
      case "spinoff":
        return t("typeSpinoff");
      case "merger":
        return t("typeMerger");
      case "voting_structure_change":
        return t("typeVotingStructureChange");
      case "board_mode_change":
        return "Change board mode";
      default:
        return type.replaceAll("_", " ");
    }
  }

  function resolutionVoteLabel(vote: "yes" | "no" | "abstain"): string {
    if (vote === "yes") return t("voteYes");
    if (vote === "no") return t("voteNo");
    return t("voteAbstain");
  }

  function resolutionCategoryLabel(category: string): string {
    switch (category) {
      case "governance":
        return t("catGovernance");
      case "dividend":
        return t("catDividend");
      case "executive":
        return t("catExecutive");
      case "strategic":
        return t("catStrategic");
      case "social":
        return t("catSocial");
      case "environmental":
        return t("catEnvironmental");
      default:
        return category;
    }
  }

  function statusLabel(status: string): string {
    switch (status) {
      case "pending":
        return t("statusPending");
      case "pending_class_consent":
        return t("statusPendingClassConsent");
      case "approved":
        return t("statusApproved");
      case "rejected":
        return t("statusRejected");
      case "open":
        return t("statusOpenVote");
      case "passed":
        return t("statusPassed");
      case "failed":
        return t("statusFailed");
      default:
        return status;
    }
  }

  return (
    <div className="grid gap-8 xl:grid-cols-2">
      <DenseSection
        title={t("agendaTitle")}
        help={boardHelp("agenda")}
        meta={t("agendaMeta", { count: agenda.length })}
        actions={
          canPropose ? (
            <SmallButton
              tone={showPropose ? "default" : "primary"}
              onClick={() => setShowPropose(!showPropose)}
            >
              {showPropose ? t("proposeClose") : t("proposeItem")}
            </SmallButton>
          ) : undefined
        }
      >
        <div className="space-y-3 pt-1">
          {votingStructureConsent && (
            <div className="space-y-2 rounded-lg border border-card-border bg-card-elevated/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body font-medium text-foreground">
                  {t("structureConsentTitle")}
                </span>
                <span className="font-mono text-body-sm tabular-nums text-muted">
                  {t("structureConsentTally", {
                    shareClass: t(
                      votingStructureConsent.targetClass === "weighted"
                        ? "structureConsentWeighted"
                        : "structureConsentCommon"
                    ),
                    yes: formatCount(votingStructureConsent.yesShares),
                    no: formatCount(votingStructureConsent.noShares),
                    turn: votingStructureConsent.resolvesTurn,
                  })}
                </span>
              </div>
              <p className="text-body-sm text-muted">
                {t("structureConsentTarget", {
                  target:
                    votingStructureConsent.targetMultiplier === null
                      ? t("structureConsentTargetSingle")
                      : t("agendaWvrMultiplier", {
                          multiplier: votingStructureConsent.targetMultiplier,
                        }),
                })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {isShareholder && (
                  <SmallButton onClick={() => onVoteStructureConsent("yes")}>
                    {t("structureConsentFor")}
                  </SmallButton>
                )}
                {isShareholder && (
                  <SmallButton tone="danger" onClick={() => onVoteStructureConsent("no")}>
                    {t("structureConsentAgainst")}
                  </SmallButton>
                )}
                {votingStructureConsent.myVote && (
                  <span className="text-body-sm text-muted">
                    {t("structureConsentMyVote", {
                      vote:
                        votingStructureConsent.myVote === "yes"
                          ? t("structureConsentFor")
                          : t("structureConsentAgainst"),
                    })}
                  </span>
                )}
              </div>
            </div>
          )}
          {showPropose && (
            <div className="space-y-3 rounded-lg border border-card-border bg-card-elevated/30 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-body-sm text-muted">
                  {t("agendaTypeLabel")}
                  <select
                    value={agendaType}
                    onChange={(e) => setAgendaType(e.target.value)}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  >
                    <option value="dividend_change">{t("typeDividendChange")}</option>
                    <option value="major_acquisition">{t("typeMajorAcquisition")}</option>
                    <option value="major_sale">{t("typeMajorSale")}</option>
                    <option value="ceo_confidence">{t("typeCeoConfidence")}</option>
                    <option value="policy_change">{t("typePolicyChange")}</option>
                    <option value="spinoff">{t("typeSpinoff")}</option>
                    <option value="merger">{t("typeMerger")}</option>
                    <option value="voting_structure_change">
                      {t("typeVotingStructureChange")}
                    </option>
                    <option value="board_mode_change">Change board mode</option>
                  </select>
                </label>
                <label className="block text-body-sm text-muted">
                  {t("agendaTitleLabel")}
                  <input
                    type="text"
                    value={agendaTitle}
                    onChange={(e) => setAgendaTitle(e.target.value)}
                    placeholder={t("agendaTitlePlaceholder")}
                    maxLength={120}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  />
                </label>
              </div>
              {agendaType === "board_mode_change" && setAgendaBoardMode && (
                <label className="block text-body-sm text-muted">
                  Target board mode
                  <select
                    value={agendaBoardMode}
                    onChange={(e) =>
                      setAgendaBoardMode(e.target.value as "none" | "simplified" | "full")
                    }
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  >
                    <option value="none">No board (0 seats)</option>
                    <option value="simplified">Simplified (3 seats)</option>
                    <option value="full">Full board (up to 5 seats)</option>
                  </select>
                </label>
              )}
              {agendaType === "voting_structure_change" && (
                <label className="block text-body-sm text-muted">
                  {t("agendaWvrLabel")}
                  <select
                    value={agendaWvrMultiplier}
                    onChange={(e) => setAgendaWvrMultiplier(e.target.value)}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  >
                    <option value="single">{t("agendaWvrSingle")}</option>
                    {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((multiplier) => (
                      <option key={multiplier} value={String(multiplier)}>
                        {t("agendaWvrMultiplier", { multiplier })}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block text-body-sm text-muted">
                {t("agendaDescLabel")}
                <textarea
                  value={agendaDesc}
                  onChange={(e) => setAgendaDesc(e.target.value)}
                  placeholder={t("agendaDescPlaceholder")}
                  maxLength={500}
                  rows={2}
                  className={`mt-1 ${BOARD_INPUT_CLASS}`}
                />
              </label>
              <div className="flex items-center gap-2">
                <SmallButton tone="primary" disabled={proposing} onClick={onProposeAgenda}>
                  {proposing ? t("submitting") : t("submitProposal")}
                </SmallButton>
                <SmallButton onClick={() => setShowPropose(false)}>{t("proposeClose")}</SmallButton>
              </div>
            </div>
          )}

          {agenda.length === 0 ? (
            <p className="py-2 text-body-sm text-muted">{t("agendaEmpty")}</p>
          ) : (
            <div className="divide-y divide-card-border/60">
              {agenda.map((item) => (
                <div key={item.id} className="space-y-1.5 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                        {agendaTypeLabel(item.type)}
                      </span>
                      <span className="text-body font-medium text-foreground">{item.title}</span>
                    </div>
                    <span className={`text-body-sm font-medium ${statusTextTone(item.status)}`}>
                      {statusLabel(item.status)}
                    </span>
                  </div>
                  <p className="text-body-sm text-muted">{item.description}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-body-sm text-muted">
                        {t("agendaProposedBy", { proposer: agendaProposerLabel(item) })}
                      </span>
                      <span className="font-mono text-body-sm tabular-nums text-muted">
                        {t("tallyLine", {
                          yes: formatCount(item.yesVotes),
                          no: formatCount(item.noVotes),
                          abstain: formatCount(item.abstentions),
                        })}
                      </span>
                      {item.status === "pending" && (
                        <span className="text-body-sm text-muted">
                          {agendaVoteTiming(
                            item.proposedTurn,
                            item.voteMinTurns ?? BOARD_VOTE_MIN_TURNS
                          )}
                        </span>
                      )}
                    </div>
                    {isDirector && item.status === "pending" && (
                      <div className="flex items-center gap-1.5">
                        <SmallButton onClick={() => onVoteAgenda(item.id, "yes")}>
                          {t("voteYes")}
                        </SmallButton>
                        <SmallButton tone="danger" onClick={() => onVoteAgenda(item.id, "no")}>
                          {t("voteNo")}
                        </SmallButton>
                        <SmallButton onClick={() => onVoteAgenda(item.id, "abstain")}>
                          {t("voteAbstain")}
                        </SmallButton>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </DenseSection>

      <DenseSection
        title={t("resolutionsTitle")}
        help={boardHelp("resolutions")}
        meta={t("resolutionsMeta", { count: proposals.length })}
        actions={
          canPropose ? (
            <SmallButton
              tone={showResolution ? "default" : "primary"}
              onClick={() => setShowResolution(!showResolution)}
            >
              {showResolution ? t("proposeClose") : t("proposeResolution")}
            </SmallButton>
          ) : undefined
        }
      >
        <div className="space-y-3 pt-1">
          {showResolution && (
            <div className="space-y-3 rounded-lg border border-card-border bg-card-elevated/30 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-body-sm text-muted">
                  {t("resCategoryLabel")}
                  <select
                    value={resolutionCategory}
                    onChange={(e) => setResolutionCategory(e.target.value)}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  >
                    <option value="governance">{t("catGovernance")}</option>
                    <option value="dividend">{t("catDividend")}</option>
                    <option value="executive">{t("catExecutive")}</option>
                    <option value="strategic">{t("catStrategic")}</option>
                    <option value="social">{t("catSocial")}</option>
                    <option value="environmental">{t("catEnvironmental")}</option>
                  </select>
                </label>
                <label className="block text-body-sm text-muted">
                  {t("agendaTitleLabel")}
                  <input
                    type="text"
                    value={resolutionTitle}
                    onChange={(e) => setResolutionTitle(e.target.value)}
                    placeholder={t("resTitlePlaceholder")}
                    maxLength={120}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  />
                </label>
              </div>
              <label className="block text-body-sm text-muted">
                {t("agendaDescLabel")}
                <textarea
                  value={resolutionDesc}
                  onChange={(e) => setResolutionDesc(e.target.value)}
                  placeholder={t("resDescPlaceholder")}
                  maxLength={500}
                  rows={2}
                  className={`mt-1 ${BOARD_INPUT_CLASS}`}
                />
              </label>
              <label className="flex items-center gap-2 text-body-sm text-foreground">
                <input
                  type="checkbox"
                  checked={resolutionBinding}
                  onChange={(e) => setResolutionBinding(e.target.checked)}
                />
                <span>{t("resBindingLabel")}</span>
              </label>
              <div className="flex items-center gap-2">
                <SmallButton
                  tone="primary"
                  disabled={submittingResolution}
                  onClick={onProposeResolution}
                >
                  {submittingResolution ? t("submitting") : t("submitProposal")}
                </SmallButton>
                <SmallButton onClick={() => setShowResolution(false)}>
                  {t("proposeClose")}
                </SmallButton>
              </div>
            </div>
          )}

          {proposals.length === 0 ? (
            <p className="py-2 text-body-sm text-muted">{t("resolutionsEmpty")}</p>
          ) : (
            <div className="divide-y divide-card-border/60">
              {proposals.map((prop) => {
                const myVote = myResolutionVotes[prop.id];
                const hasVoted = myVote === "yes" || myVote === "no" || myVote === "abstain";
                return (
                  <div key={prop.id} className="space-y-1.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm ${
                            prop.binding ? "font-medium text-warning" : "text-muted"
                          }`}
                        >
                          {prop.binding ? t("bindingBadge") : t("advisoryBadge")}
                        </span>
                        <span className="text-body-sm text-muted">
                          {resolutionCategoryLabel(prop.category)}
                        </span>
                        <span className="text-body font-medium text-foreground">{prop.title}</span>
                      </div>
                      <span className={`text-body-sm font-medium ${statusTextTone(prop.status)}`}>
                        {statusLabel(prop.status)}
                      </span>
                    </div>
                    <p className="text-body-sm text-muted">{prop.description}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="font-mono text-body-sm tabular-nums text-muted">
                        {t("proposedByMeta", { author: prop.proposerName, turn: prop.closesTurn })}{" "}
                        ·{" "}
                        {t("tallyLine", {
                          yes: formatCount(prop.yesVotes),
                          no: formatCount(prop.noVotes),
                          abstain: formatCount(prop.abstentions),
                        })}
                      </span>
                      {hasVoted ? (
                        <span className="rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm font-medium text-foreground">
                          {t("yourResolutionVote", { vote: resolutionVoteLabel(myVote) })}
                        </span>
                      ) : isShareholder && prop.status === "open" ? (
                        <div className="flex items-center gap-1.5">
                          <SmallButton onClick={() => onVoteResolution(prop.id, "yes")}>
                            {t("voteYes")}
                          </SmallButton>
                          <SmallButton
                            tone="danger"
                            onClick={() => onVoteResolution(prop.id, "no")}
                          >
                            {t("voteNo")}
                          </SmallButton>
                          <SmallButton onClick={() => onVoteResolution(prop.id, "abstain")}>
                            {t("voteAbstain")}
                          </SmallButton>
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DenseSection>
    </div>
  );
}
