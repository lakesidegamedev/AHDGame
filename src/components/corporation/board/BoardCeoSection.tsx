"use client";

import { useTranslations } from "next-intl";
import type { CorporationDetail, VoteTally } from "../CorporationPageTypes";
import { formatCount } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";
import {
  BOARD_VOTE_MIN_TURNS,
  boardVoteResolvesTurn,
  boardVoteTurnsRemaining,
} from "@/lib/corporations/board/voteRules";
import { DenseSection, SmallButton } from "../dense/DenseKit";
import { BOARD_INPUT_CLASS } from "./types";

export interface CeoVoteState {
  tallies: VoteTally[];
  myVote: string | null;
  totalVotes?: number;
  pendingCeoCharacterId?: string | null;
  ceoCharacterId?: string | null;
  ceoVacant?: boolean;
  ceoInterim?: boolean;
  ceoVoteOpenedTurn?: number | null;
  ceoVoteMinTurns?: number;
  canAppointInterim?: boolean;
}

interface BoardCeoSectionProps {
  corporation: CorporationDetail;
  myCharacterId: string | null;
  isDirector: boolean;
  ceoVotes: CeoVoteState | null;
  currentTurn: number;
  loading: boolean;
  interimCharacterId: string;
  onInterimCharacterChange: (characterId: string) => void;
  onVoteCeo: (characterId: string) => void;
  onWithdrawCeoVote: () => void;
  onAppointInterim: () => void;
}

export default function BoardCeoSection({
  corporation,
  myCharacterId,
  isDirector,
  ceoVotes,
  currentTurn,
  loading,
  interimCharacterId,
  onInterimCharacterChange,
  onVoteCeo,
  onWithdrawCeoVote,
  onAppointInterim,
}: BoardCeoSectionProps) {
  const t = useTranslations("corporations.board");
  const tallies = ceoVotes?.tallies ?? [];
  const ceoSeatVacant = ceoVotes?.ceoVacant ?? corporation.ceoVacant === true;
  const ceoIsInterim = ceoVotes?.ceoInterim ?? corporation.ceoInterim === true;
  const ceoVoteOpenedTurn = ceoVotes?.ceoVoteOpenedTurn ?? null;
  const ceoVoteMinTurns = ceoVotes?.ceoVoteMinTurns ?? BOARD_VOTE_MIN_TURNS;
  const ceoVoteResolvesTurn = boardVoteResolvesTurn(ceoVoteOpenedTurn, ceoVoteMinTurns);
  const ceoVoteTurnsRemaining = boardVoteTurnsRemaining(
    ceoVoteOpenedTurn,
    currentTurn,
    ceoVoteMinTurns
  );
  const totalCorpShares = corporation.totalShares ?? 0;

  const eligibleCeoCandidateMap = new Map<string, (typeof corporation.shareholders)[number]>();
  for (const sh of corporation.shareholders) {
    if (!sh.characterId || eligibleCeoCandidateMap.has(sh.characterId)) continue;
    if (sh.isImperial || sh.isNpp || sh.isFund || sh.corporationId) continue;
    const seatedCeo = sh.characterId === corporation.ceoCharacterId;
    const soleOwnerReclaim =
      corporation.isPrivate === true &&
      corporation.ceoVacant === true &&
      sh.characterId === myCharacterId &&
      totalCorpShares > 0 &&
      sh.shares / totalCorpShares >= 0.99;
    const eligible =
      seatedCeo ||
      soleOwnerReclaim ||
      (sh.homeState === corporation.headquartersState && sh.countryId === corporation.countryId);
    if (eligible) eligibleCeoCandidateMap.set(sh.characterId, sh);
  }
  const eligibleCeoCandidates = [...eligibleCeoCandidateMap.values()];

  return (
    <DenseSection
      title={t("ceoTitle")}
      help={boardHelp("ceoLeadership")}
      meta={
        ceoIsInterim
          ? t("ceoMetaInterim")
          : ceoSeatVacant
            ? t("ceoMetaVacant")
            : t("ceoMetaElected")
      }
    >
      <div className="space-y-3 pt-1">
        <p className="text-body-sm text-muted">{t("ceoIntro")}</p>
        {ceoIsInterim && <p className="text-body-sm text-primary">{t("ceoInterimNote")}</p>}
        {corporation.pendingCeoCharacterId && (
          <p className="text-body-sm text-warning">{t("ceoOfferPending")}</p>
        )}
        {ceoVoteResolvesTurn != null && (
          <p className="text-body-sm text-muted">
            {ceoVoteTurnsRemaining > 0
              ? t("boardVoteClosesIn", { turns: ceoVoteTurnsRemaining })
              : t("boardVoteClosesAt", { turn: ceoVoteResolvesTurn })}
          </p>
        )}
        {tallies.length > 0 && (
          <div className="space-y-1">
            <h4 className="text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
              {t("ceoCurrentVotes")}
            </h4>
            <div className="divide-y divide-card-border/60">
              {tallies.map((tally) => (
                <div
                  key={tally.characterId}
                  className="flex items-center justify-between py-2 text-body"
                >
                  <span className="min-w-0 truncate text-foreground">{tally.name}</span>
                  <span className="shrink-0 text-body-sm text-muted">
                    {formatCount(tally.votes)} {tally.votes === 1 ? "vote" : "votes"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        {isDirector ? (
          <div className="space-y-4">
            <div className="space-y-2">
              <h4 className="text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                {t("ceoVoteFor")}
              </h4>
              {eligibleCeoCandidates.length === 0 ? (
                <p className="text-body-sm italic text-muted">{t("ceoNoCandidates")}</p>
              ) : (
                <div className="divide-y divide-card-border/60">
                  {eligibleCeoCandidates.map((sh) => {
                    const selected = ceoVotes?.myVote === sh.characterId;
                    const votes = tallies.find(
                      (tally) => tally.characterId === sh.characterId
                    )?.votes;
                    return (
                      <div
                        key={sh.characterId}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-body font-medium text-foreground">
                            {sh.name}
                          </div>
                          <div className="text-body-sm text-muted">
                            {formatCount(sh.shares)} {t("colShares")}
                            {votes !== undefined
                              ? ` · ${t("ceoBoardVotes", { count: formatCount(votes) })}`
                              : ""}
                          </div>
                        </div>
                        <SmallButton
                          tone={selected ? "danger" : "primary"}
                          disabled={loading}
                          onClick={() =>
                            selected ? onWithdrawCeoVote() : onVoteCeo(sh.characterId as string)
                          }
                        >
                          {selected ? t("ceoWithdrawVote") : t("ceoVoteFor")}
                        </SmallButton>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            {(ceoVotes?.canAppointInterim ?? ceoSeatVacant) && (
              <div className="space-y-2 rounded-lg border border-card-border bg-card p-3">
                <h4 className="text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                  {t("ceoAppointTitle")}
                </h4>
                <p className="text-body-sm text-muted">{t("ceoAppointHint")}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={t("ceoSelectCandidate")}
                    value={interimCharacterId}
                    onChange={(e) => onInterimCharacterChange(e.target.value)}
                    className={BOARD_INPUT_CLASS}
                  >
                    <option value="">{t("ceoSelectCandidate")}</option>
                    {eligibleCeoCandidates.map((sh) => (
                      <option key={sh.characterId} value={sh.characterId}>
                        {sh.name}
                      </option>
                    ))}
                  </select>
                  <SmallButton
                    tone="primary"
                    disabled={!interimCharacterId || loading}
                    onClick={onAppointInterim}
                  >
                    {loading ? t("ceoAppointing") : t("ceoAppointButton")}
                  </SmallButton>
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-body-sm text-muted">{t("ceoDirectorsOnly")}</p>
        )}
      </div>
    </DenseSection>
  );
}
