"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { formatCount } from "@/lib/ui/numbers";
import { boardHelp } from "@/lib/corporations/board/helpText";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { DenseSection, SmallButton, TableScroll, Td, Th } from "../dense/DenseKit";
import type { BoardBallot, BoardMoney, BoardRemovalVote, BoardSeat } from "./types";

interface BoardSeatsSectionProps {
  board: BoardSeat[];
  seatCount: number;
  upForElection: number[];
  ballots: BoardBallot[];
  boardChairSeat: number | null;
  boardChairTermEndTurn: number | null;
  chairVoteTally: Record<string, number>;
  myChairVote: number | null;
  canVoteChair: boolean;
  votingChair: boolean;
  onVoteChair: (seat: number) => void;
  canVote: boolean;
  isShareholder: boolean;
  myCharacterId: string | null;
  currentTurn: number;
  boardChairVoteResolvesTurn: number | null;
  removalVote: BoardRemovalVote | null;
  removalCooldownTurnsRemaining: number;
  canOpenRemovalVote: boolean;
  runningFor: number | null;
  withdrawingCandidacy?: boolean;
  money: BoardMoney;
  onRun: (seat: number) => void;
  onWithdrawCandidacy: () => void;
  onResign: (seat: number) => void;
  onOpenRemovalVote: (seat: number) => void;
  onVoteRemoval: (seat: number, vote: "yes" | "no") => void;
}

export default function BoardSeatsSection({
  board,
  seatCount,
  upForElection,
  ballots,
  boardChairSeat,
  boardChairTermEndTurn,
  chairVoteTally,
  myChairVote,
  canVoteChair,
  votingChair,
  onVoteChair,
  canVote,
  isShareholder,
  myCharacterId,
  currentTurn,
  boardChairVoteResolvesTurn,
  removalVote,
  removalCooldownTurnsRemaining,
  canOpenRemovalVote,
  runningFor,
  withdrawingCandidacy,
  money,
  onRun,
  onWithdrawCandidacy,
  onResign,
  onOpenRemovalVote,
  onVoteRemoval,
}: BoardSeatsSectionProps) {
  const t = useTranslations("corporations.board");
  const [showAllSeats, setShowAllSeats] = useState(false);
  const [confirmRemovalSeat, setConfirmRemovalSeat] = useState<number | null>(null);

  const filledCount = board.filter((s) => Boolean(s.directorName)).length;
  const seatedDirectors = board.filter((s) => Boolean(s.directorName));
  const chairSeat =
    boardChairSeat != null ? board.find((s) => s.seat === boardChairSeat) : undefined;
  const myHeldSeat =
    myCharacterId == null
      ? null
      : (board.find((s) => s.directorCharacterId === myCharacterId)?.seat ?? null);
  const isSeatedDirector = myHeldSeat !== null;
  const contestedSeats = new Set(ballots.filter((b) => b.candidates.length > 0).map((b) => b.seat));
  const myRunningSeat =
    myCharacterId == null
      ? null
      : (ballots.find((b) => b.candidates.some((c) => c.characterId === myCharacterId))?.seat ??
        null);

  const activeSeats = board.filter(
    (s) => Boolean(s.directorName) || contestedSeats.has(s.seat) || s.seat === myRunningSeat
  );
  const hiddenVacantCount = board.length - activeSeats.length;
  const visibleSeats = showAllSeats || hiddenVacantCount === 0 ? board : activeSeats;
  const firstOpenSeat = upForElection[0] ?? null;
  const runnableOpenSeat =
    myHeldSeat != null ? (upForElection.includes(myHeldSeat) ? myHeldSeat : null) : firstOpenSeat;
  const chairVoteActive = Object.values(chairVoteTally).some((votes) => votes > 0);
  const removalTargetName =
    removalVote != null
      ? (board.find((s) => s.seat === removalVote.seat)?.directorName ?? t("vacant"))
      : null;
  const removalOpener = (() => {
    if (removalVote == null) return null;
    const name = removalVote.openedByName?.trim();
    const seatLabel =
      removalVote.openedBySeat != null
        ? t("seatLabel", { seat: removalVote.openedBySeat + 1 })
        : null;
    if (name && seatLabel) return `${name} (${seatLabel})`;
    return name ?? seatLabel;
  })();
  const removalTurnsRemaining =
    removalVote != null ? Math.max(0, removalVote.resolvesTurn - currentTurn) : 0;
  const showActionsColumn = visibleSeats.some(
    (seat) =>
      (seat.upForElection && canVote) ||
      myRunningSeat === seat.seat ||
      (myCharacterId != null && seat.directorCharacterId === myCharacterId) ||
      (Boolean(seat.directorName) && canOpenRemovalVote)
  );

  return (
    <div className="space-y-6">
      <DenseSection
        title={t("chairTitle")}
        help={boardHelp("chair")}
        meta={chairSeat ? t("chairCurrent", { seat: chairSeat.seat + 1 }) : t("chairNone")}
      >
        <div className="space-y-3 pt-1">
          {chairSeat ? (
            <p className="text-body-sm text-muted">
              {chairSeat.directorName}
              {boardChairTermEndTurn != null
                ? ` · ${t("chairTermEnds", { turn: boardChairTermEndTurn })}`
                : ""}
            </p>
          ) : seatedDirectors.length === 0 ? (
            <p className="text-body-sm text-muted">{t("chairNoSeated")}</p>
          ) : (
            <>
              <p className="text-body-sm text-muted">
                {seatedDirectors.length === 1 ? t("chairVoteSoleDirectorHint") : t("chairVoteHint")}
              </p>
              {chairVoteActive && boardChairVoteResolvesTurn != null && (
                <p className="text-body-sm text-muted">
                  {t("chairVoteCloses", { turn: boardChairVoteResolvesTurn })}
                </p>
              )}
              <div
                role="group"
                aria-label={t("chairSelectAria")}
                className={`${PILL_TRACK} flex-wrap`}
              >
                {seatedDirectors.map((s) => {
                  const votes = chairVoteTally[String(s.seat)] ?? 0;
                  const mine = myChairVote === s.seat;
                  return (
                    <button
                      key={s.seat}
                      type="button"
                      aria-pressed={mine}
                      disabled={!canVoteChair || votingChair}
                      onClick={() => onVoteChair(s.seat)}
                      className={`h-7 px-2.5 text-body-sm disabled:cursor-default ${pillClass(
                        mine
                      )}`}
                    >
                      {t("seatLabel", { seat: s.seat + 1 })} · {s.directorName}
                      {votes > 0 ? ` (${t("chairVotes", { count: votes })})` : ""}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </DenseSection>

      <DenseSection
        title={t("removalTitle")}
        help={boardHelp("recall")}
        meta={
          removalVote
            ? t("removalSeatMeta", { seat: removalVote.seat + 1 })
            : removalCooldownTurnsRemaining > 0
              ? t("removalCooldownMeta", { turns: removalCooldownTurnsRemaining })
              : t("removalReadyMeta")
        }
      >
        <div className="space-y-2 pt-1">
          {removalVote ? (
            <>
              <p className="text-body-sm text-muted">
                {t("removalVoteOpenFor", { name: removalTargetName ?? t("vacant") })}
              </p>
              {removalOpener && (
                <p className="text-body-sm text-muted">
                  {t("removalOpenedBy", { opener: removalOpener })}
                </p>
              )}
              <p className="font-mono text-body-sm tabular-nums text-muted">
                {t("removalTally", {
                  yes: formatCount(removalVote.yesShares),
                  no: formatCount(removalVote.noShares),
                  threshold: formatCount(removalVote.thresholdShares),
                  total: formatCount(removalVote.totalCastShares),
                })}
              </p>
              <p className="text-body-sm text-muted">
                {t("removalResolvesTurn", { turn: removalVote.resolvesTurn })}
                {removalTurnsRemaining > 0
                  ? ` · ${t("boardVoteClosesIn", { turns: removalTurnsRemaining })}`
                  : ""}
              </p>
              {isShareholder ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <SmallButton tone="danger" onClick={() => onVoteRemoval(removalVote.seat, "yes")}>
                    {removalVote.myVote === "yes"
                      ? t("removalVoteYesSelected")
                      : t("removalVoteYes")}
                  </SmallButton>
                  <SmallButton
                    tone={removalVote.myVote === "no" ? "primary" : "default"}
                    onClick={() => onVoteRemoval(removalVote.seat, "no")}
                  >
                    {removalVote.myVote === "no" ? t("removalVoteNoSelected") : t("removalVoteNo")}
                  </SmallButton>
                </div>
              ) : (
                <p className="text-body-sm text-muted">{t("removalShareholdersOnly")}</p>
              )}
            </>
          ) : removalCooldownTurnsRemaining > 0 ? (
            <p className="text-body-sm text-muted">
              {t("removalCooldownHint", { turns: removalCooldownTurnsRemaining })}
            </p>
          ) : canOpenRemovalVote ? (
            <p className="text-body-sm text-muted">{t("removalOpenHint")}</p>
          ) : (
            <p className="text-body-sm text-muted">{t("removalOnlyChairCeo")}</p>
          )}
        </div>
      </DenseSection>

      <DenseSection
        title={t("rosterTitle")}
        help={boardHelp("seats")}
        meta={t("rosterMeta", { filled: filledCount, total: seatCount })}
        actions={
          <>
            {canVote && runnableOpenSeat !== null && myRunningSeat === null && (
              <SmallButton
                tone="primary"
                disabled={runningFor !== null}
                onClick={() => onRun(runnableOpenSeat)}
              >
                {runningFor === runnableOpenSeat
                  ? t("runningShort")
                  : t("runForSeat", { seat: runnableOpenSeat + 1 })}
              </SmallButton>
            )}
            {myRunningSeat !== null && (
              <>
                <span className="text-body-sm font-medium text-primary">
                  {t("runningForSeat", { seat: myRunningSeat + 1 })}
                </span>
                <SmallButton
                  tone="danger"
                  disabled={withdrawingCandidacy === true}
                  onClick={onWithdrawCandidacy}
                >
                  {withdrawingCandidacy === true
                    ? t("withdrawingCandidacy")
                    : t("withdrawCandidacy")}
                </SmallButton>
              </>
            )}
            {hiddenVacantCount > 0 && (
              <SmallButton onClick={() => setShowAllSeats((open) => !open)}>
                {showAllSeats ? t("collapseVacant") : t("showAllSeats", { total: seatCount })}
              </SmallButton>
            )}
          </>
        }
      >
        {visibleSeats.length === 0 ? (
          <p className="py-2.5 text-body-sm text-muted">
            {t("allVacantNotice", { total: seatCount })}
          </p>
        ) : (
          <div className="pt-1">
            {isSeatedDirector && myHeldSeat != null && (
              <p className="pb-2 text-body-sm text-muted">
                {t("ownSeatOnlyHint", { seat: myHeldSeat + 1 })}
              </p>
            )}
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>{t("colSeat")}</Th>
                    <Th>{t("colDirector")}</Th>
                    <Th>{t("colStatus")}</Th>
                    <Th>{t("colTerm")}</Th>
                    <Th align="right">{t("colFee")}</Th>
                    {showActionsColumn && <Th align="right">{t("colActions")}</Th>}
                  </tr>
                </thead>
                <tbody>
                  {visibleSeats.map((seat) => {
                    const isFilled = Boolean(seat.directorName);
                    const isMine =
                      myCharacterId != null && seat.directorCharacterId === myCharacterId;
                    const isChair = boardChairSeat === seat.seat;
                    const isMyRun = myRunningSeat === seat.seat;
                    const confirmingRemoval = confirmRemovalSeat === seat.seat;
                    return (
                      <tr
                        key={seat.seat}
                        className="even:bg-card-border/[0.07] hover:bg-card-elevated/40"
                      >
                        <Td className="font-medium text-foreground">
                          <span className="inline-flex items-center gap-1.5">
                            <span>{t("seatLabel", { seat: seat.seat + 1 })}</span>
                            {isChair && (
                              <span className="rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                                {t("chairBadge")}
                              </span>
                            )}
                          </span>
                        </Td>
                        <Td>
                          {isFilled ? (
                            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                              <span>{seat.directorName}</span>
                              {isMine && (
                                <span className="rounded border border-card-border bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                                  {t("youBadge")}
                                </span>
                              )}
                            </span>
                          ) : (
                            <span className="italic text-muted">{t("vacant")}</span>
                          )}
                        </Td>
                        <Td>
                          {seat.upForElection ? (
                            <span className="text-body-sm font-medium text-warning">
                              {t("statusOpen")}
                            </span>
                          ) : (
                            <span className="text-body-sm text-muted">{t("statusSeated")}</span>
                          )}
                        </Td>
                        <Td className="font-mono text-muted">
                          {isFilled
                            ? t("termRange", { start: seat.termStartTurn, end: seat.termEndTurn })
                            : t("termOpen")}
                        </Td>
                        <Td align="right" className="text-muted">
                          {isFilled && seat.compensation > 0 ? money.fmt(seat.compensation) : "-"}
                        </Td>
                        {showActionsColumn && (
                          <Td align="right" numeric={false}>
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {seat.upForElection &&
                                canVote &&
                                !isMyRun &&
                                (myHeldSeat === null || seat.seat === myHeldSeat) && (
                                  <SmallButton
                                    disabled={runningFor === seat.seat}
                                    onClick={() => onRun(seat.seat)}
                                  >
                                    {runningFor === seat.seat ? t("runningShort") : t("runShort")}
                                  </SmallButton>
                                )}
                              {isMyRun && (
                                <span className="text-body-sm font-medium text-primary">
                                  {t("runningShort")}
                                </span>
                              )}
                              {isMine && (
                                <SmallButton tone="danger" onClick={() => onResign(seat.seat)}>
                                  {t("resign")}
                                </SmallButton>
                              )}
                              {isFilled && !isMine && canOpenRemovalVote && (
                                <>
                                  {confirmingRemoval ? (
                                    <>
                                      <SmallButton
                                        tone="danger"
                                        onClick={() => {
                                          setConfirmRemovalSeat(null);
                                          onOpenRemovalVote(seat.seat);
                                        }}
                                      >
                                        {t("confirmOpenRemovalVote")}
                                      </SmallButton>
                                      <SmallButton onClick={() => setConfirmRemovalSeat(null)}>
                                        {t("proposeClose")}
                                      </SmallButton>
                                    </>
                                  ) : (
                                    <SmallButton onClick={() => setConfirmRemovalSeat(seat.seat)}>
                                      {t("openRemovalVote")}
                                    </SmallButton>
                                  )}
                                </>
                              )}
                            </div>
                          </Td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
            {!showAllSeats && hiddenVacantCount > 0 && (
              <p className="pt-2 text-body-sm text-muted">
                {t("hiddenVacantCount", { count: hiddenVacantCount })}
              </p>
            )}
          </div>
        )}
      </DenseSection>
    </div>
  );
}
