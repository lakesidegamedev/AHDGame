"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { formatCount } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";
import { DenseSection, KVList, KVRow, SmallButton, TableScroll, Td, Th } from "../dense/DenseKit";
import type { BoardBallot, BoardElectionHolder } from "./types";

interface BoardElectionsSectionProps {
  upForElection: number[];
  nextElectionTurn: number | null;
  currentTurn: number;
  ballots: BoardBallot[];
  holders: BoardElectionHolder[];
  canVote: boolean;
  myElectionVotes?: Record<string, string>;
  myElectionOppositions?: Record<string, string>;
  nppVoteStats?: Record<string, number>;
  votingFor: string | null;
  onVote: (seat: number, candidateId: string) => void;
  onOppose: (seat: number, candidateId: string) => void;
  onCancelVote: (seat: number) => void;
}

const HOLDERS_COLLAPSED = 6;

export default function BoardElectionsSection({
  upForElection,
  nextElectionTurn,
  currentTurn,
  ballots,
  holders,
  canVote,
  myElectionVotes,
  myElectionOppositions,
  nppVoteStats,
  votingFor,
  onVote,
  onOppose,
  onCancelVote,
}: BoardElectionsSectionProps) {
  const t = useTranslations("corporations.board");
  const [showAllHolders, setShowAllHolders] = useState(false);

  const activeBallots = ballots.filter((b) => b.candidates.length > 0);
  const declaredCount = activeBallots.reduce((total, b) => total + b.candidates.length, 0);
  const turnsUntilExpiry =
    nextElectionTurn === null ? null : Math.max(0, nextElectionTurn - currentTurn);
  const nppEntries = nppVoteStats ? Object.entries(nppVoteStats) : [];
  const visibleHolders = showAllHolders ? holders : holders.slice(0, HOLDERS_COLLAPSED);

  function holderKindLabel(kind: string): string {
    switch (kind) {
      case "character":
        return t("holderCharacter");
      case "corporation":
        return t("holderCorporation");
      case "imperial":
        return t("holderImperial");
      case "npp":
        return t("holderNpp");
      default:
        return kind;
    }
  }

  return (
    <div className="space-y-6">
      <DenseSection
        title={t("electionsTitle")}
        help={boardHelp("elections")}
        meta={t("electionsMeta", { open: upForElection.length, candidates: declaredCount })}
      >
        <div className="space-y-3 pt-1">
          {nextElectionTurn !== null && turnsUntilExpiry !== null && (
            <p className="text-body-sm text-muted">
              {turnsUntilExpiry === 0
                ? t("nextTermNow", { turn: nextElectionTurn })
                : t("nextTermNote", { turn: nextElectionTurn, turns: turnsUntilExpiry })}
            </p>
          )}
          <p className="text-body-sm text-muted">{t("electionsHint")}</p>

          {activeBallots.length === 0 ? (
            <p className="py-1 text-body-sm text-muted">
              {upForElection.length > 0 ? t("noCandidates") : t("noOpenSeats")}
            </p>
          ) : (
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>{t("colSeat")}</Th>
                    <Th>{t("colCandidate")}</Th>
                    <Th align="right">{t("colShares")}</Th>
                    <Th align="right">{t("colVotes")}</Th>
                    <Th align="right">{t("colAgainst")}</Th>
                    <Th align="right">{t("colNet")}</Th>
                    <Th align="right">{t("colVoteCloses")}</Th>
                    {canVote && <Th align="right">{t("colActions")}</Th>}
                  </tr>
                </thead>
                <tbody>
                  {activeBallots.flatMap((ballot) => {
                    const supportedId = myElectionVotes?.[String(ballot.seat)];
                    const opposedId = myElectionOppositions?.[String(ballot.seat)];
                    const resolvesTurn = ballot.resolvesTurn ?? null;
                    const voteTurnsRemaining =
                      resolvesTurn === null ? null : Math.max(0, resolvesTurn - currentTurn);
                    return ballot.candidates.map((candidate) => {
                      const voteKey = `${ballot.seat}-${candidate.characterId}`;
                      const opposeKey = `${voteKey}-oppose`;
                      const cancelKey = `${ballot.seat}-cancel`;
                      const supported = supportedId === candidate.characterId;
                      const opposed = opposedId === candidate.characterId;
                      return (
                        <tr
                          key={voteKey}
                          className="even:bg-card-border/[0.07] hover:bg-card-elevated/40"
                        >
                          <Td className="font-medium text-foreground">
                            {t("seatLabel", { seat: ballot.seat + 1 })}
                          </Td>
                          <Td className="font-medium text-foreground">{candidate.name}</Td>
                          <Td align="right" className="text-muted">
                            {formatCount(candidate.shares)}
                          </Td>
                          <Td align="right">{formatCount(candidate.votes ?? 0)}</Td>
                          <Td align="right" className="text-error">
                            {formatCount(candidate.opposedVotes ?? 0)}
                          </Td>
                          <Td align="right">{formatCount(candidate.netVotes ?? 0)}</Td>
                          <Td align="right" numeric={false} className="text-body-sm text-muted">
                            {resolvesTurn === null || voteTurnsRemaining === null
                              ? ""
                              : voteTurnsRemaining > 0
                                ? t("boardVoteClosesIn", { turns: voteTurnsRemaining })
                                : t("boardVoteClosesAt", { turn: resolvesTurn })}
                          </Td>
                          {canVote && (
                            <Td align="right" numeric={false}>
                              {supported || opposed ? (
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <span className="text-body-sm font-medium text-primary">
                                    {supported ? t("yourVote") : t("youOppose")}
                                  </span>
                                  <SmallButton
                                    disabled={votingFor === cancelKey}
                                    onClick={() => onCancelVote(ballot.seat)}
                                  >
                                    {votingFor === cancelKey ? t("cancelling") : t("cancelVote")}
                                  </SmallButton>
                                </div>
                              ) : (
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <SmallButton
                                    tone="primary"
                                    disabled={votingFor === voteKey}
                                    onClick={() => onVote(ballot.seat, candidate.characterId)}
                                  >
                                    {votingFor === voteKey ? t("voting") : t("vote")}
                                  </SmallButton>
                                  <SmallButton
                                    tone="danger"
                                    disabled={votingFor === opposeKey}
                                    onClick={() => onOppose(ballot.seat, candidate.characterId)}
                                  >
                                    {votingFor === opposeKey ? t("opposing") : t("oppose")}
                                  </SmallButton>
                                </div>
                              )}
                            </Td>
                          )}
                        </tr>
                      );
                    });
                  })}
                </tbody>
              </table>
            </TableScroll>
          )}

          {nppEntries.length > 0 && (
            <div className="pt-2">
              <div className="mb-1 text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
                {t("nppLastElection")}
              </div>
              <KVList>
                {nppEntries.map(([candidateId, power]) => {
                  const name =
                    ballots.flatMap((b) => b.candidates).find((c) => c.characterId === candidateId)
                      ?.name ?? candidateId.slice(-6);
                  return <KVRow key={candidateId} label={name} value={formatCount(power)} />;
                })}
              </KVList>
            </div>
          )}
        </div>
      </DenseSection>

      {holders.length > 0 && (
        <DenseSection
          title={t("votingShareholders")}
          meta={formatCount(holders.length)}
          actions={
            holders.length > HOLDERS_COLLAPSED ? (
              <SmallButton onClick={() => setShowAllHolders((open) => !open)}>
                {showAllHolders ? t("showFewer") : t("showAllHolders", { count: holders.length })}
              </SmallButton>
            ) : undefined
          }
        >
          <div className="pt-1">
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>{t("colShareholder")}</Th>
                    <Th>{t("colType")}</Th>
                    <Th align="right">{t("colShares")}</Th>
                    <Th align="right">{t("colVotingPower")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {visibleHolders.map((holder) => (
                    <tr
                      key={`${holder.kind}-${holder.id}`}
                      className="even:bg-card-border/[0.07] hover:bg-card-elevated/40"
                    >
                      <Td wrap>
                        <div className="font-medium text-foreground">{holder.name}</div>
                        {holder.kind === "corporation" && (
                          <div className="text-body-sm text-muted">
                            {t("votedByCeo", { ceo: holder.ceoName ?? t("unknownCeo") })}
                          </div>
                        )}
                      </Td>
                      <Td className="text-muted">{holderKindLabel(holder.kind)}</Td>
                      <Td align="right" className="text-muted">
                        {formatCount(holder.shares)}
                        {holder.superShares > 0 && (
                          <span className="ml-1.5 text-muted">
                            ({t("superSharesSuffix", { count: holder.superShares })})
                          </span>
                        )}
                      </Td>
                      <Td align="right" className="font-medium text-foreground">
                        {formatCount(holder.votingPower)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </div>
        </DenseSection>
      )}
    </div>
  );
}
