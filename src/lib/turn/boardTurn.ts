import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationCeoVotesCollection } from "@/lib/db/repositories/corporationCeoVotes";
import { fadeBoardScandals } from "@/lib/corporations/board/scandals";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { shareholderVotingPower } from "@/lib/corporations/superShares";
import {
  BOARD_CHAIR_TERM_TURNS,
  chairTermExpired,
  resolveAgendaItem,
  tallyChairVotes,
} from "@/lib/corporations/board/rules";
import {
  boardModeEffects,
  resizeBoardForMode,
  resolveBoardMode,
} from "@/lib/corporations/board/boardMode";
import {
  DEFAULT_CEO_ALIGNMENT,
  boardConfidenceVoteEffect,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import {
  CEO_OUSTER_COOLDOWN_TURNS,
  CEO_OUSTER_PRICE_MULTIPLIER,
  CEO_OUSTER_PRICE_PENALTY_TURNS,
  buildCeoOusterNews,
  ceoOusterCooldownRemaining,
  recordCeoOusterCooldown,
} from "@/lib/corporations/board/ceoOusterRules";
import {
  dedupeCeoBallots,
  majorityCeoCandidate,
  tallyDirectorCeoBallots,
  type CeoBallot,
} from "@/lib/corporations/board/ceoVoteRules";
import {
  UNCONTESTED_BOARD_VOTE_TURNS,
  boardVoteMinTurns,
  boardVoteReady,
  chairVoteMinTurns,
  tallyBoardRemovalVotes,
} from "@/lib/corporations/board/voteRules";
import {
  computeVotingStructureSuperShares,
  currentVotingStructureMultiplier,
  requiredConsentClass,
  tallyClassConsent,
  votingStructureChangeKind,
  type VotingStructureMultiplier,
} from "@/lib/corporations/board/votingStructureRules";
import { createSystemNewsPosts } from "@/lib/news";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import {
  boardNotificationInputs,
  loadBoardRecipients,
  type BoardRecipient,
} from "@/lib/corporations/board/boardNotifications";
import { ObjectId } from "mongodb";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";

/**
 * Turn-phase resolution for Board of Directors elections and agenda items.
 *
 * Resolves pending board elections (seating candidates based on votes) and
 * pending agenda items (approving/rejecting based on director votes) at turn end.
 * Applies effects of approved items (dividend changes, etc.).
 */
export async function processBoardTurn(
  db: Db,
  turn: number
): Promise<{
  electionsResolved: number;
  agendaResolved: number;
  warnings: string[];
}> {
  const warnings: string[] = [];
  await fadeBoardScandals(db, turn);
  let electionsResolved = 0;
  let agendaResolved = 0;

  const corps = await corporationsCollection(db)
    .find(
      { boardOfDirectors: { $exists: true, $ne: [] } },
      {
        projection: {
          _id: 1,
          name: 1,
          userId: 1,
          ceoId: 1,
          ceoType: 1,
          ceoVacant: 1,
          ceoInterim: 1,
          ceoSalary: 1,
          ceoOusterCooldowns: 1,
          pendingCeoCharacterId: 1,
          ceoDeclinedCandidateId: 1,
          ceoVoteOpenedTurn: 1,
          sequentialId: 1,
          boardOfDirectors: 1,
          superShareMultiplier: 1,
          superSharesAdoptedAtTurn: 1,
          votingStructureConsent: 1,
          boardChairSeat: 1,
          boardChairTermStartTurn: 1,
          boardChairTermEndTurn: 1,
          boardChairVotes: 1,
          boardChairVoteOpenedTurn: 1,
          boardAgenda: 1,
          boardElectionCandidates: 1,
          boardElectionVotes: 1,
          boardElectionVoteOpenedTurn: 1,
          boardElectionOpposeVotes: 1,
          boardRecallVotes: 1,
          boardRecallVoteSeat: 1,
          boardRecallVoteOpenedTurn: 1,
          boardRecallVoteDirectorId: 1,
          boardRecallVoteDirectorName: 1,
          shareholders: 1,
          totalShares: 1,
          dividendRate: 1,
          ceoPay: 1,
          liquidCapital: 1,
          sharePrice: 1,
          fundamentalSharePrice: 1,
          earningsHistory: 1,
          financialDistressSinceTurn: 1,
          updatedAt: 1,
        },
      }
    )
    .toArray();

  if (corps.length === 0) {
    return { electionsResolved, agendaResolved, warnings };
  }

  const ops: AnyBulkWriteOperation<Corporation>[] = [];
  const notifications: NotificationInput[] = [];
  const oustedEvents: Array<{
    corp: Corporation;
    ceoId: ObjectId;
    ayes: number;
    nos: number;
    formerCeoCanReturn: boolean;
    recipients: BoardRecipient[];
  }> = [];
  const recipientsByCorp = await loadBoardRecipients(db, corps);
  const ceoBallotsByCorp = new Map<string, CeoBallot[]>();
  const ceoElectionCorpIds = corps
    .filter((corp) => {
      if (corp.ceoVoteOpenedTurn == null) {
        // Legacy votes have no open turn. Only check vacant seats so seated
        // and idle corporations are not scanned every turn.
        const seatVacant = corp.ceoVacant === true || corp.ceoId == null;
        return seatVacant && !corp.pendingCeoCharacterId;
      }
      if (boardVoteReady(corp.ceoVoteOpenedTurn, turn)) return true;
      // Load ballots for open votes old enough to settle so an uncontested
      // ballot (every seated director has voted) can resolve on the next turn.
      return turn - corp.ceoVoteOpenedTurn >= UNCONTESTED_BOARD_VOTE_TURNS;
    })
    .map((corp) => corp._id);
  if (ceoElectionCorpIds.length > 0) {
    const rawVotes = await corporationCeoVotesCollection<{
      _id?: ObjectId;
      corporationId: ObjectId;
      voterCharacterId: ObjectId;
      voterCorporationId?: ObjectId;
      candidateCharacterId: ObjectId;
      createdAt: Date;
      updatedAt?: Date;
    }>(db)
      .find(
        { corporationId: { $in: ceoElectionCorpIds } },
        {
          projection: {
            corporationId: 1,
            voterCharacterId: 1,
            voterCorporationId: 1,
            candidateCharacterId: 1,
            createdAt: 1,
            updatedAt: 1,
          },
        }
      )
      .toArray();
    const grouped = new Map<string, CeoBallot[]>();
    for (const vote of rawVotes) {
      const key = vote.corporationId.toString();
      const list = grouped.get(key) ?? [];
      list.push({
        voterKey: (vote.voterCorporationId ?? vote.voterCharacterId).toString(),
        voterIsCorporation: Boolean(vote.voterCorporationId),
        candidateId: vote.candidateCharacterId.toString(),
        timestamp: (vote.updatedAt ?? vote.createdAt)?.getTime?.() ?? 0,
        tieId: vote._id?.toString() ?? vote.candidateCharacterId.toString(),
      });
      grouped.set(key, list);
    }
    for (const [key, list] of grouped) {
      ceoBallotsByCorp.set(key, dedupeCeoBallots(list));
    }
  }
  const ceoOfferEvents: Array<{ corp: Corporation; candidateId: string }> = [];

  for (const corp of corps) {
    const board = corp.boardOfDirectors ?? [];
    const recipients = recipientsByCorp.get(corp._id.toString()) ?? [];
    const seatCount = board.length;
    if (seatCount === 0) continue;

    const pendingCeoId = corp.pendingCeoCharacterId?.toString();
    if (pendingCeoId && ceoOusterCooldownRemaining(corp, pendingCeoId, turn) > 0) {
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $unset: { pendingCeoCharacterId: "" },
            $set: { updatedAt: new Date() },
          },
        },
      });
    }

    const ceoBallots = ceoBallotsByCorp.get(corp._id.toString());
    if (ceoBallots) {
      const directorIds = new Set<string>();
      for (const seat of board) {
        if (seat.directorCharacterId) directorIds.add(seat.directorCharacterId.toString());
      }
      const { counts } = tallyDirectorCeoBallots(ceoBallots, directorIds);
      const ballotVoterIds = ceoBallots
        .filter((ballot) => !ballot.voterIsCorporation && directorIds.has(ballot.voterKey))
        .map((ballot) => ballot.voterKey);
      const ceoVoteReady = boardVoteReady(
        corp.ceoVoteOpenedTurn,
        turn,
        boardVoteMinTurns({ seatedDirectorIds: directorIds, voterIds: ballotVoterIds })
      );
      const candidateId = ceoVoteReady ? majorityCeoCandidate(counts, directorIds.size) : null;
      const incumbentId =
        corp.ceoVacant === true || corp.ceoType === "imperial" || corp.ceoType === "npp"
          ? null
          : (corp.ceoId?.toString() ?? null);
      if (
        candidateId &&
        candidateId !== incumbentId &&
        ceoOusterCooldownRemaining(corp, candidateId, turn) <= 0 &&
        corp.pendingCeoCharacterId?.toString() !== candidateId &&
        corp.ceoDeclinedCandidateId?.toString() !== candidateId
      ) {
        ceoOfferEvents.push({ corp, candidateId });
      }
    }

    const seatedAfter = new Map<number, string | null>();
    const seatedNamesAfter = new Map<number, string | null>();
    for (const s of board) {
      seatedAfter.set(s.seat, s.directorCharacterId ? String(s.directorCharacterId) : null);
      seatedNamesAfter.set(s.seat, s.directorName ?? null);
    }

    // A director may hold only one seat. Historical duplicates (from the old
    // run-for-every-seat bug) are cleaned up here: keep the lowest-numbered
    // seat for each character and vacate the rest.
    const seatsByDirector = new Map<string, number[]>();
    for (const s of board) {
      if (s.directorCharacterId) {
        const key = s.directorCharacterId.toString();
        const list = seatsByDirector.get(key) ?? [];
        list.push(s.seat);
        seatsByDirector.set(key, list);
      }
    }
    const seatsToVacate: number[] = [];
    for (const [, seatList] of seatsByDirector) {
      if (seatList.length <= 1) continue;
      const sorted = [...seatList].sort((a, b) => a - b);
      // Keep the first (lowest number); vacate the rest.
      for (const seat of sorted.slice(1)) {
        seatsToVacate.push(seat);
      }
    }
    for (const seat of seatsToVacate) {
      seatedAfter.set(seat, null);
      seatedNamesAfter.set(seat, null);
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $set: {
              [`boardOfDirectors.${seat}.directorCharacterId`]: null,
              [`boardOfDirectors.${seat}.directorName`]: null,
              [`boardOfDirectors.${seat}.termEndTurn`]: 0,
              updatedAt: new Date(),
            },
          },
        },
      });
    }

    const currentTurn = turn;
    const openingSeats = board
      .filter(
        (s) =>
          s.directorName != null &&
          (s.termEndTurn ?? 0) <= currentTurn &&
          s.electionNoticeTurn !== (s.termEndTurn ?? 0)
      )
      .map((s) => s.seat);
    if (openingSeats.length > 0) {
      for (const seat of openingSeats) {
        const termEnd = board.find((s) => s.seat === seat)?.termEndTurn ?? 0;
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $set: {
                [`boardOfDirectors.${seat}.electionNoticeTurn`]: termEnd,
                updatedAt: new Date(),
              },
            },
          },
        });
      }
      const seatLabels = openingSeats.map((seat) => `Seat ${seat + 1}`).join(", ");
      notifications.push(
        ...boardNotificationInputs({
          recipients,
          type: "board_election_opened",
          title: `Board election opened at ${corp.name}`,
          message: `${seatLabels} ${openingSeats.length === 1 ? "is" : "are"} up for election. Shareholders can run or vote on the Board tab.`,
          metadata: { corporationId: corp._id.toString(), seats: openingSeats },
        })
      );
    }
    const rawCandidates =
      (
        corp as {
          boardElectionCandidates?: Array<{
            characterId: string;
            name: string;
            seat: number;
            shares: number;
          }>;
        }
      ).boardElectionCandidates ?? [];

    const primarySeatByDirector = new Map<string, number>();
    for (const [directorId, seatList] of seatsByDirector) {
      primarySeatByDirector.set(directorId, Math.min(...seatList));
    }
    // A candidate may only run for one seat, and a sitting director cannot run
    // for a different seat. Legacy duplicates collapse to the lowest seat.
    const seenCandidates = new Set<string>();
    const candidates = [...rawCandidates]
      .sort((a, b) => a.seat - b.seat)
      .filter((c) => {
        if (seenCandidates.has(c.characterId)) return false;
        const heldSeat = primarySeatByDirector.get(c.characterId);
        if (heldSeat != null && heldSeat !== c.seat) return false;
        seenCandidates.add(c.characterId);
        return true;
      });
    if (candidates.length !== rawCandidates.length) {
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $set: { boardElectionCandidates: candidates, updatedAt: new Date() } },
        },
      });
    }
    const votes =
      (corp as { boardElectionVotes?: Record<string, Record<string, string>> })
        .boardElectionVotes ?? {};
    const electionOpenedTurns =
      (corp as { boardElectionVoteOpenedTurn?: Record<string, number> })
        .boardElectionVoteOpenedTurn ?? {};
    const opposeVotes = corp.boardElectionOpposeVotes ?? {};

    // Resolve elections for seats up for election
    const seatsUpForElection = board
      .filter((s) => {
        const termEnd = s.termEndTurn ?? 0;
        return termEnd <= currentTurn && s.directorName != null;
      })
      .map((s) => s.seat);

    // Also include vacant seats
    const vacantSeats = board.filter((s) => s.directorName == null).map((s) => s.seat);
    const seatsToResolve = [...new Set([...seatsUpForElection, ...vacantSeats])];

    // Track how NPP shareholders spread their votes across this election.
    const nppStats = new Map<string, number>();
    let hasPendingElection = false;

    for (const seat of seatsToResolve) {
      const seatCandidates = candidates.filter((c) => c.seat === seat);
      if (seatCandidates.length === 0) continue;

      // Build a map of voter -> shares for vote weighting (character, corp, npp)
      const shareholderByVoterId = new Map<string, number>();
      for (const sh of corp.shareholders ?? []) {
        const power = shareholderVotingPower(corp, sh);
        if (sh.characterId) {
          shareholderByVoterId.set(sh.characterId.toString(), power);
        } else if (sh.corporationId) {
          shareholderByVoterId.set(`corp:${sh.corporationId.toString()}`, power);
        } else if (sh.nppId) {
          shareholderByVoterId.set(`npp:${sh.nppId.toString()}`, power);
        }
      }

      // NPP shareholders vote automatically, spreading across candidates instead
      // of piling onto a single one. Each NPP picks the next candidate in
      // round-robin order so their power distributes across the ballot.
      const seatVotes: Record<string, string> = { ...(votes[String(seat)] ?? {}) };
      const nppShareholders = (corp.shareholders ?? []).filter((sh) => sh.nppId);
      const candidateIds = seatCandidates.map((c) => c.characterId);
      let nppIndex = 0;
      for (const sh of nppShareholders) {
        const key = `npp:${sh.nppId!.toString()}`;
        if (seatVotes[key]) continue; // already cast this cycle
        if (candidateIds.length === 0) continue;
        const pick = candidateIds[nppIndex % candidateIds.length];
        seatVotes[key] = pick;
        nppIndex++;
        nppStats.set(pick, (nppStats.get(pick) ?? 0) + shareholderVotingPower(corp, sh));
      }

      const seatOpposeVotes: Record<string, string> = { ...(opposeVotes[String(seat)] ?? {}) };
      const seatOpenedTurn = electionOpenedTurns[String(seat)];
      if (
        Object.keys(seatVotes).length === 0 &&
        Object.keys(seatOpposeVotes).length === 0 &&
        seatOpenedTurn == null
      ) {
        hasPendingElection = true;
        continue;
      }
      const effectiveOpenedTurn =
        seatOpenedTurn ?? (nppShareholders.length > 0 ? currentTurn : undefined);
      if (!boardVoteReady(effectiveOpenedTurn, currentTurn)) {
        hasPendingElection = true;
        if (seatOpenedTurn == null) {
          ops.push({
            updateOne: {
              filter: { _id: corp._id },
              update: {
                $set: {
                  [`boardElectionVoteOpenedTurn.${seat}`]: currentTurn,
                  updatedAt: new Date(),
                },
              },
            },
          });
        }
        continue;
      }

      // Tally support and opposition per candidate, weighted by voter's shares.
      const tally = new Map<string, number>();
      const opposeTally = new Map<string, number>();
      for (const c of seatCandidates) {
        tally.set(c.characterId, 0);
        opposeTally.set(c.characterId, 0);
      }
      for (const [voterId, candidateId] of Object.entries(seatVotes)) {
        if (!tally.has(candidateId)) continue;
        const voterShares = shareholderByVoterId.get(voterId) ?? 0;
        const weight = Math.max(1, voterShares);
        tally.set(candidateId, (tally.get(candidateId) ?? 0) + weight);
      }
      for (const [voterId, candidateId] of Object.entries(seatOpposeVotes)) {
        if (!opposeTally.has(candidateId)) continue;
        const voterShares = shareholderByVoterId.get(voterId) ?? 0;
        const weight = Math.max(1, voterShares);
        opposeTally.set(candidateId, (opposeTally.get(candidateId) ?? 0) + weight);
      }

      // Net support decides the seat; a tie goes to the candidate with more shares.
      let winnerId: string | null = null;
      let maxNet = 0;
      let maxShares = -1;
      for (const c of seatCandidates) {
        const net = (tally.get(c.characterId) ?? 0) - (opposeTally.get(c.characterId) ?? 0);
        if (net <= 0) continue;
        if (net > maxNet || (net === maxNet && c.shares > maxShares)) {
          maxNet = net;
          maxShares = c.shares;
          winnerId = c.characterId;
        }
      }

      if (winnerId) {
        const winner = seatCandidates.find((c) => c.characterId === winnerId)!;
        const termEnd = currentTurn + 48; // 2-year term (48 turns)
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $set: {
                [`boardOfDirectors.${seat}.directorCharacterId`]: new ObjectId(winner.characterId),
                [`boardOfDirectors.${seat}.directorName`]: winner.name,
                [`boardOfDirectors.${seat}.termStartTurn`]: currentTurn,
                [`boardOfDirectors.${seat}.termEndTurn`]: termEnd,
                [`boardOfDirectors.${seat}.votesReceived`]: maxNet,
                updatedAt: new Date(),
              },
            },
          },
        });
        seatedAfter.set(seat, winnerId);
        seatedNamesAfter.set(seat, winner.name);
        electionsResolved++;

        notifications.push(
          ...boardNotificationInputs({
            recipients,
            type: "board_election_resolved",
            title: "Board election resolved",
            message: `${winner.name} has been elected to board seat ${seat + 1} of ${corp.name}.`,
            metadata: { corporationId: corp._id.toString(), seat, directorName: winner.name },
          })
        );
      }
    }

    // Resolve the active board removal vote, or legacy recall votes.
    const recallVotes = corp.boardRecallVotes ?? {};
    const activeRecallSeat =
      typeof corp.boardRecallVoteSeat === "number" ? corp.boardRecallVoteSeat : null;
    const activeRecallOpenedTurn = corp.boardRecallVoteOpenedTurn ?? null;
    const recallSeats =
      activeRecallSeat != null
        ? [activeRecallSeat]
        : [
            ...new Set(
              Object.keys(recallVotes)
                .map((seat) => Number(seat))
                .filter((seat) => Number.isInteger(seat))
            ),
          ];
    let clearRecallVotes = false;
    for (const seat of recallSeats) {
      const seatRecallVotes = recallVotes[String(seat)] ?? {};
      const seatObj = board.find((s) => s.seat === seat);
      const isActiveVote = activeRecallSeat === seat;
      if (!seatObj || !seatObj.directorName) {
        if (isActiveVote || activeRecallSeat == null) clearRecallVotes = true;
        continue;
      }
      const originalRecallDirectorId =
        (
          corp as {
            boardRecallVoteDirectorId?: unknown;
            boardRecallVoteTargetDirectorId?: unknown;
            boardRecallTargetDirectorId?: unknown;
          }
        ).boardRecallVoteDirectorId ??
        (corp as { boardRecallVoteTargetDirectorId?: unknown }).boardRecallVoteTargetDirectorId ??
        (corp as { boardRecallTargetDirectorId?: unknown }).boardRecallTargetDirectorId;
      const originalRecallDirectorName =
        (
          corp as {
            boardRecallVoteDirectorName?: unknown;
            boardRecallVoteTargetDirectorName?: unknown;
            boardRecallTargetDirectorName?: unknown;
          }
        ).boardRecallVoteDirectorName ??
        (corp as { boardRecallVoteTargetDirectorName?: unknown })
          .boardRecallVoteTargetDirectorName ??
        (corp as { boardRecallTargetDirectorName?: unknown }).boardRecallTargetDirectorName;
      const directorChanged =
        seatedAfter.get(seat) !== (seatObj.directorCharacterId?.toString() ?? null) ||
        (originalRecallDirectorId != null &&
          String(originalRecallDirectorId) !== String(seatObj.directorCharacterId)) ||
        (originalRecallDirectorName != null &&
          String(originalRecallDirectorName) !== String(seatObj.directorName)) ||
        (originalRecallDirectorId == null &&
          originalRecallDirectorName == null &&
          activeRecallOpenedTurn != null &&
          (seatObj as { termStartTurn?: number }).termStartTurn != null &&
          (seatObj as { termStartTurn?: number }).termStartTurn! > activeRecallOpenedTurn);
      if (directorChanged) {
        if (isActiveVote || activeRecallSeat == null) clearRecallVotes = true;
        continue;
      }
      if (activeRecallSeat != null && !boardVoteReady(activeRecallOpenedTurn, currentTurn)) {
        continue;
      }
      if (Object.keys(seatRecallVotes).length === 0) {
        if (isActiveVote) clearRecallVotes = true;
        continue;
      }

      const tally = tallyBoardRemovalVotes({
        votes: seatRecallVotes,
        shareholders: (corp.shareholders ?? []).map((sh) => ({
          characterId: sh.characterId?.toString(),
          corporationId: sh.corporationId?.toString(),
          shares: sh.shares,
        })),
      });
      if (tally.passed) {
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $set: {
                [`boardOfDirectors.${seat}.directorCharacterId`]: null,
                [`boardOfDirectors.${seat}.directorName`]: null,
                [`boardOfDirectors.${seat}.termEndTurn`]: 0,
                updatedAt: new Date(),
              },
            },
          },
        });
        seatedAfter.set(seat, null);
        seatedNamesAfter.set(seat, null);
        electionsResolved++;

        notifications.push(
          ...boardNotificationInputs({
            recipients,
            type: "board_recall_resolved",
            title: "Director removed by board vote",
            message: `${seatObj.directorName} has been removed from board seat ${seat + 1} of ${corp.name} by shareholder vote.`,
            metadata: { corporationId: corp._id.toString(), seat },
          })
        );
      }
      if (isActiveVote || activeRecallSeat == null) clearRecallVotes = true;
    }
    if (clearRecallVotes) {
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $set: {
              boardRecallVotes: {},
              boardRecallVoteSeat: null,
              boardRecallVoteOpenedTurn: null,
              boardRecallVoteOpenedByName: null,
              boardRecallVoteOpenedBySeat: null,
              boardRecallVoteDirectorId: null,
              boardRecallVoteDirectorName: null,
              updatedAt: new Date(),
            },
          },
        },
      });
    }

    // Board chair: half a director term, elected by seated directors.
    const chairSeat = (corp as { boardChairSeat?: number | null }).boardChairSeat ?? null;
    const chairTermEnd =
      (corp as { boardChairTermEndTurn?: number | null }).boardChairTermEndTurn ?? null;
    const chairVotes = (corp as { boardChairVotes?: Record<string, number> }).boardChairVotes ?? {};
    const chairVoteOpenedTurn = corp.boardChairVoteOpenedTurn ?? null;
    const chairOccupantBefore =
      chairSeat != null
        ? (board.find((s) => s.seat === chairSeat)?.directorCharacterId?.toString() ?? null)
        : null;
    const chairOccupantAfter = chairSeat != null ? (seatedAfter.get(chairSeat) ?? null) : null;
    const chairStanding =
      chairSeat != null &&
      Boolean(chairOccupantAfter) &&
      chairOccupantBefore === chairOccupantAfter &&
      !chairTermExpired(chairTermEnd, currentTurn);

    if (chairSeat != null && !chairStanding) {
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $set: {
              boardChairSeat: null,
              boardChairTermStartTurn: null,
              boardChairTermEndTurn: null,
              updatedAt: new Date(),
            },
          },
        },
      });
    }

    const seatedBoard = [...seatedAfter.entries()].map(([seat, directorId]) => ({
      seat,
      directorCharacterId: directorId,
    }));
    const seatedIds = seatedBoard
      .map((seat) => seat.directorCharacterId)
      .filter((id): id is string => id != null && id !== "");
    if (
      !chairStanding &&
      Object.keys(chairVotes).length > 0 &&
      boardVoteReady(
        chairVoteOpenedTurn,
        currentTurn,
        chairVoteMinTurns({ votes: chairVotes, board: seatedBoard })
      )
    ) {
      const { winnerSeat } = tallyChairVotes({ votes: chairVotes, board: seatedBoard });
      if (winnerSeat !== null) {
        const winnerName = seatedNamesAfter.get(winnerSeat) ?? "Director";
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $set: {
                boardChairSeat: winnerSeat,
                boardChairTermStartTurn: currentTurn,
                boardChairTermEndTurn: currentTurn + BOARD_CHAIR_TERM_TURNS,
                boardChairVotes: {},
                boardChairVoteOpenedTurn: null,
                updatedAt: new Date(),
              },
            },
          },
        });
        if (corp.userId) {
          notifications.push({
            userId: corp.userId,
            type: "board_chair_elected",
            title: "Board chair elected",
            message: `${winnerName} has been elected board chair of ${corp.name} for a ${BOARD_CHAIR_TERM_TURNS}-turn term.`,
            metadata: { corporationId: corp._id.toString(), seat: winnerSeat },
          });
        }
      } else {
        ops.push({
          updateOne: {
            filter: { _id: corp._id },
            update: {
              $set: {
                boardChairVotes: {},
                boardChairVoteOpenedTurn: null,
                updatedAt: new Date(),
              },
            },
          },
        });
      }
    }

    // Resolve pending agenda items
    const agenda =
      (
        corp as {
          boardAgenda?: Array<{
            id: string;
            type: string;
            title: string;
            status: string;
            yesVotes: number;
            noVotes: number;
            abstentions: number;
            proposedTurn: number;
            rate?: number;
            superShareMultiplier?: number | null;
            targetBoardMode?: "none" | "simplified" | "full" | null;
            targetCeoId?: string | null;
            votes?: Record<string, string> | null;
          }>;
        }
      ).boardAgenda ?? [];

    const filledSeats = board.filter((s) => s.directorName != null).length;
    const pendingItems = agenda.filter((a) => a.status === "pending");
    let ceoAlreadyOusted = corp.ceoVacant === true;
    for (const item of pendingItems) {
      // Board votes stay open for the minimum vote window, or settle on the
      // next turn once every seated director has voted.
      const itemVoterIds = Object.keys(item.votes ?? {});
      if (
        !boardVoteReady(
          item.proposedTurn,
          currentTurn,
          boardVoteMinTurns({ seatedDirectorIds: seatedIds, voterIds: itemVoterIds })
        )
      ) {
        continue;
      }

      // Require a quorum (majority of filled seats voting) and a majority of
      // yes over no votes. A single director cannot pass a change alone.
      const invalidConfidenceTarget =
        item.type === "ceo_confidence" &&
        (ceoAlreadyOusted ||
          item.targetCeoId == null ||
          item.targetCeoId !== corp.ceoId?.toString());
      let status = invalidConfidenceTarget
        ? "tabled"
        : resolveAgendaItem({
            yesVotes: item.yesVotes,
            noVotes: item.noVotes,
            abstentions: item.abstentions,
            totalEligible: filledSeats > 0 ? filledSeats : board.length,
          });
      let approved = status === "approved";

      const updateFields: Record<string, unknown> = {
        "boardAgenda.$.status": status,
        "boardAgenda.$.resolvedTurn": currentTurn,
        updatedAt: new Date(),
      };

      // Apply the effect of approved agenda items. A dividend_change item sets
      // the corporate dividend rate to the proposed value once the board votes
      // yes, so a single director cannot set it alone.
      if (approved && item.type === "dividend_change" && typeof item.rate === "number") {
        updateFields.dividendRate = item.rate;
        updateFields.lastDividendChange = new Date();
      }
      if (
        item.type === "ceo_confidence" &&
        !invalidConfidenceTarget &&
        corp.ceoType === "npp" &&
        corp.ceoPay
      ) {
        const eff = boardConfidenceVoteEffect(approved, currentTurn);
        const curAlign = corp.ceoPay.alignment ?? DEFAULT_CEO_ALIGNMENT;
        updateFields["ceoPay.alignment"] = Math.max(
          0,
          Math.min(100, curAlign + eff.alignmentDelta)
        );
        if (eff.forCauseRemovalUntilTurn != null) {
          updateFields["ceoPay.forCauseRemovalUntilTurn"] = eff.forCauseRemovalUntilTurn;
        }
      }

      let shouldOustCeo = false;
      let structureConsentOpened: "common" | "weighted" | null = null;
      let structureTarget: VotingStructureMultiplier | null = null;
      if (approved && item.type === "board_mode_change" && item.targetBoardMode) {
        const resized = resizeBoardForMode({
          existing: (corp.boardOfDirectors ?? []).map((seat) => ({
            ...seat,
            directorCharacterId: seat.directorCharacterId ?? null,
            directorName: seat.directorName ?? null,
            votesReceived: seat.votesReceived ?? 0,
            upForElection: seat.upForElection ?? false,
          })),
          mode: item.targetBoardMode,
          totalShares: corp.totalShares ?? 0,
          currentTurn,
        });
        Object.assign(updateFields, resized);
      }

      if (approved && item.type === "voting_structure_change") {
        const currentMultiplier = currentVotingStructureMultiplier(corp);
        const rawTarget = item.superShareMultiplier;
        const target = rawTarget === null || rawTarget === undefined ? null : rawTarget;
        const kind =
          rawTarget === undefined ? "noop" : votingStructureChangeKind(currentMultiplier, target);
        const consentClass =
          kind === "noop" ? null : requiredConsentClass(currentMultiplier, target);
        if (kind === "noop" || consentClass === null || corp.votingStructureConsent) {
          status = "rejected";
          approved = false;
        } else {
          structureTarget = target;
          structureConsentOpened = consentClass;
          updateFields["boardAgenda.$.status"] = "pending_class_consent";
          updateFields["boardAgenda.$.resolvedTurn"] = currentTurn;
          updateFields.votingStructureConsent = {
            agendaId: item.id,
            targetMultiplier: target,
            targetClass: consentClass,
            openedTurn: currentTurn,
            votes: {},
          };
        }
      }

      if (
        item.type === "ceo_confidence" &&
        status === "rejected" &&
        !invalidConfidenceTarget &&
        corp.ceoId
      ) {
        const formerCeoId = corp.ceoId;
        const formerCeoCanReturn = (corp.ceoType ?? "character") === "character";
        shouldOustCeo = true;
        ceoAlreadyOusted = true;
        updateFields.ceoVacant = true;
        updateFields.ceoVacantSinceTurn = currentTurn;
        updateFields.ceoOusterPricePenalty = {
          multiplier: CEO_OUSTER_PRICE_MULTIPLIER,
          untilTurn: currentTurn + CEO_OUSTER_PRICE_PENALTY_TURNS,
        };
        if (formerCeoCanReturn) {
          updateFields.ceoOusterCooldowns = recordCeoOusterCooldown(
            corp.ceoOusterCooldowns,
            formerCeoId.toString(),
            currentTurn
          );
        }
        ops.push({
          updateOne: {
            filter: { _id: corp._id, ceoHistory: { $exists: true } },
            update: { $set: { "ceoHistory.$[t].endTurn": currentTurn } },
            arrayFilters: [{ "t.holderId": formerCeoId, "t.endTurn": { $exists: false } }],
          },
        } as AnyBulkWriteOperation<Corporation>);
        oustedEvents.push({
          corp,
          ceoId: formerCeoId,
          ayes: item.yesVotes,
          nos: item.noVotes,
          formerCeoCanReturn,
          recipients,
        });
      }

      const agendaUpdate: {
        $set: Record<string, unknown>;
        $unset?: Record<string, "">;
      } = { $set: updateFields };
      if (shouldOustCeo) {
        agendaUpdate.$unset = {
          ceoId: "",
          pendingCeoCharacterId: "",
          ceoVoteOpenedTurn: "",
          ceoInterim: "",
          caretakerCeo: "",
        };
      }

      ops.push({
        updateOne: {
          filter: { _id: corp._id, "boardAgenda.id": item.id },
          update: agendaUpdate,
        },
      });
      agendaResolved++;

      const counterField = approved ? "boardDecisionsApproved" : "boardDecisionsRejected";
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $inc: { [counterField]: 1 } },
        },
      });

      notifications.push(
        ...boardNotificationInputs({
          recipients,
          type: "board_agenda_resolved",
          title: structureConsentOpened
            ? "Shareholder class consent vote opened"
            : `Board agenda ${status}`,
          message: structureConsentOpened
            ? `The board of ${corp.name} approved a weighted voting rights change to ${structureTarget === null ? "single-class voting" : `${structureTarget}x votes per supershare`}. Holders of the ${structureConsentOpened} class shares must now consent by simple majority of votes cast. The vote stays open for at least 6 turns.`
            : invalidConfidenceTarget
              ? `The confidence vote at ${corp.name} closed without action because it no longer has a sitting CEO as its target.`
              : `Agenda item "${item.title}" was ${status} by the board of ${corp.name}.`,
          metadata: {
            corporationId: corp._id.toString(),
            agendaId: item.id,
            approved,
            ...(structureConsentOpened
              ? {
                  classConsent: structureConsentOpened,
                  targetMultiplier: structureTarget,
                }
              : {}),
          },
        })
      );
    }

    const structureConsent = (
      corp as {
        votingStructureConsent?: {
          agendaId: string;
          targetMultiplier: number | null;
          targetClass: "common" | "weighted";
          openedTurn: number;
          votes: Record<string, string>;
        } | null;
      }
    ).votingStructureConsent;
    if (structureConsent && boardVoteReady(structureConsent.openedTurn, currentTurn)) {
      const rawShareholders = corp.shareholders ?? [];
      const ruleShareholders = rawShareholders.map((sh) => ({
        characterId: sh.characterId?.toString(),
        corporationId: sh.corporationId?.toString(),
        shares: sh.shares,
        superShares: sh.superShares,
      }));
      const tally = tallyClassConsent({
        votes: structureConsent.votes ?? {},
        shareholders: ruleShareholders,
        targetClass: structureConsent.targetClass,
      });
      const passed = tally.passed;
      const currentMultiplier = currentVotingStructureMultiplier(corp);
      const targetMultiplier: VotingStructureMultiplier =
        structureConsent.targetMultiplier === null ||
        structureConsent.targetMultiplier === undefined
          ? null
          : structureConsent.targetMultiplier;
      const superShares = computeVotingStructureSuperShares(ruleShareholders, {
        currentMultiplier,
        targetMultiplier,
        ceoCharacterId:
          (corp.ceoType ?? "character") === "character" && corp.ceoId
            ? corp.ceoId.toString()
            : null,
      });
      const nextShareholders = rawShareholders.map((sh, index) => ({
        ...sh,
        superShares: superShares[index] ?? 0,
      }));
      const consentSet: Record<string, unknown> = {
        "boardAgenda.$.status": passed ? "approved" : "rejected",
        "boardAgenda.$.resolvedTurn": currentTurn,
        votingStructureConsent: null,
        updatedAt: new Date(),
      };
      const consentUnset: Record<string, ""> = {};
      if (passed) {
        consentSet.shareholders = nextShareholders;
        if (targetMultiplier === null) {
          consentUnset.superShareMultiplier = "";
          consentUnset.superSharesAdoptedAtTurn = "";
        } else {
          consentSet.superShareMultiplier = targetMultiplier;
          if (currentMultiplier === null) {
            consentSet.superSharesAdoptedAtTurn = currentTurn;
          }
        }
      }
      ops.push({
        updateOne: {
          filter: { _id: corp._id, "boardAgenda.id": structureConsent.agendaId },
          update: {
            $set: consentSet as never,
            ...(Object.keys(consentUnset).length > 0 ? { $unset: consentUnset } : {}),
          },
        },
      });
      agendaResolved++;
      notifications.push(
        ...boardNotificationInputs({
          recipients,
          type: "board_agenda_resolved",
          title: passed ? "Voting structure changed" : "Voting structure change rejected",
          message: passed
            ? `Holders of the ${structureConsent.targetClass} class approved the voting rights change at ${corp.name} by ${tally.yesShares.toLocaleString("en-US")} to ${tally.noShares.toLocaleString("en-US")} votes cast. The company now uses ${targetMultiplier === null ? "single-class voting" : `${targetMultiplier}x votes per supershare`}.`
            : `Holders of the ${structureConsent.targetClass} class did not approve the voting rights change at ${corp.name}. Votes cast: ${tally.yesShares.toLocaleString("en-US")} for and ${tally.noShares.toLocaleString("en-US")} against. The voting structure is unchanged.`,
          metadata: {
            corporationId: corp._id.toString(),
            agendaId: structureConsent.agendaId,
            targetClass: structureConsent.targetClass,
            targetMultiplier,
            passed,
          },
        })
      );
    }

    // Resolve shareholder proposals past their close turn
    const proposals =
      (
        corp as {
          shareholderProposals?: Array<{
            id: string;
            title: string;
            status: string;
            yesVotes: number;
            noVotes: number;
            abstentions: number;
            closesTurn: number;
            binding: boolean;
          }>;
        }
      ).shareholderProposals ?? [];

    const openProposals = proposals.filter(
      (p) => p.status === "open" && p.closesTurn <= currentTurn
    );
    for (const proposal of openProposals) {
      const approved = proposal.yesVotes > proposal.noVotes;
      ops.push({
        updateOne: {
          filter: { _id: corp._id, "shareholderProposals.id": proposal.id },
          update: {
            $set: {
              "shareholderProposals.$.status": approved ? "passed" : "failed",
              updatedAt: new Date(),
            },
          },
        },
      });

      notifications.push(
        ...boardNotificationInputs({
          recipients,
          type: "shareholder_proposal_resolved",
          title: `Shareholder proposal ${approved ? "passed" : "failed"}`,
          message: `Proposal "${proposal.title}" ${approved ? "passed" : "failed"} in ${corp.name}.`,
          metadata: { corporationId: corp._id.toString(), proposalId: proposal.id, approved },
        })
      );
    }

    // Clear election candidates and votes after resolution
    if (
      !hasPendingElection &&
      (rawCandidates.length > 0 ||
        candidates.length > 0 ||
        Object.keys(votes).length > 0 ||
        Object.keys(electionOpenedTurns).length > 0 ||
        Object.keys(opposeVotes).length > 0)
    ) {
      const clearSet: Record<string, unknown> = {
        boardElectionCandidates: [],
        boardElectionVotes: {},
        boardElectionVoteOpenedTurn: {},
        boardElectionOpposeVotes: {},
        updatedAt: new Date(),
      };
      if (nppStats.size > 0) {
        clearSet.boardNppVoteStats = Object.fromEntries(nppStats);
      }
      ops.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $set: clearSet },
        },
      });
    }
  }

  if (ceoOfferEvents.length > 0) {
    const corpIds = [
      ...new Map(
        ceoOfferEvents.map((event) => [event.corp._id.toString(), event.corp._id])
      ).values(),
    ];
    const candidateIds = [
      ...new Set(ceoOfferEvents.map((event) => new ObjectId(event.candidateId))),
    ];
    const bondDocs = await bondsCollection(db)
      .find(
        { corporationId: { $in: corpIds }, "holders.characterId": { $in: candidateIds } },
        { projection: { corporationId: 1, "holders.characterId": 1, "holders.units": 1 } }
      )
      .toArray();
    const blocked = new Set<string>();
    for (const bond of bondDocs as Array<{
      corporationId: ObjectId;
      holders?: Array<{ characterId?: ObjectId; units?: number }>;
    }>) {
      for (const holder of bond.holders ?? []) {
        if (holder.characterId && (holder.units ?? 0) > 0) {
          blocked.add(`${bond.corporationId.toString()}:${holder.characterId.toString()}`);
        }
      }
    }
    const allowed = ceoOfferEvents.filter(
      (event) => !blocked.has(`${event.corp._id.toString()}:${event.candidateId}`)
    );
    if (allowed.length > 0) {
      const offerCandidateIds = [
        ...new Set(allowed.map((event) => new ObjectId(event.candidateId))),
      ];
      const candidateCharacters = await charactersCollection(db)
        .find({ _id: { $in: offerCandidateIds } }, { projection: { _id: 1, userId: 1 } })
        .toArray();
      const userIdByCharacter = new Map<string, ObjectId>();
      for (const character of candidateCharacters) {
        if (character.userId) {
          userIdByCharacter.set(character._id.toString(), character.userId);
        }
      }
      for (const event of allowed) {
        const candidateOid = new ObjectId(event.candidateId);
        ops.push({
          updateOne: {
            filter: { _id: event.corp._id },
            update: {
              $set: { pendingCeoCharacterId: candidateOid, updatedAt: new Date() },
              $unset: { ceoDeclinedCandidateId: "" },
            },
          },
        });
        const candidateUserId = userIdByCharacter.get(event.candidateId);
        if (candidateUserId) {
          notifications.push({
            userId: candidateUserId,
            type: "ceo_vote_offer",
            title: "CEO Position Offered",
            message: `The board of directors of ${event.corp.name} has selected you as its top choice for CEO. Visit the corporation page to accept or decline the position.`,
            metadata: {
              corporationId: event.corp._id.toString(),
              corporationSequentialId: event.corp.sequentialId,
              corporationName: event.corp.name,
            },
          });
        }
      }
    }
  }

  const oustedCharacterIds = [
    ...new Set(
      oustedEvents
        .filter((event) => event.formerCeoCanReturn)
        .map((event) => event.ceoId.toString())
    ),
  ];
  const oustedNames = new Map<string, string>();
  if (oustedCharacterIds.length > 0) {
    const oustedCharacters = await charactersCollection(db)
      .find(
        { _id: { $in: oustedCharacterIds.map((id) => new ObjectId(id)) } },
        { projection: { _id: 1, name: 1 } }
      )
      .toArray();
    for (const character of oustedCharacters) {
      if (character.name) oustedNames.set(character._id.toString(), character.name);
    }
  }
  const oustedDetails = oustedEvents.map((event) => ({
    event,
    ceoName: event.formerCeoCanReturn
      ? (oustedNames.get(event.ceoId.toString()) ?? "The chief executive")
      : "The chief executive",
    corpName: event.corp.name || "The company",
  }));
  for (const { event, ceoName, corpName } of oustedDetails) {
    notifications.push(
      ...boardNotificationInputs({
        recipients: event.recipients,
        type: "ceo_ousted",
        title: `${corpName} CEO ousted by board`,
        message: `Ayes: ${event.ayes}, Nos: ${event.nos}. ${ceoName} has been removed as CEO. The share price takes a 5% penalty for ${CEO_OUSTER_PRICE_PENALTY_TURNS} turns${event.formerCeoCanReturn ? `, and they cannot return as CEO for ${CEO_OUSTER_COOLDOWN_TURNS} turns` : ""}. The board may appoint an interim CEO or elect a permanent replacement.`,
        metadata: {
          corporationId: event.corp._id.toString(),
          ayes: event.ayes,
          nos: event.nos,
          ...(event.formerCeoCanReturn ? { formerCeoCharacterId: event.ceoId.toString() } : {}),
        },
      })
    );
  }

  const corpModeQuery = await corporationsCollection(db)
    .find(
      { boardMode: "none", publicFloat: { $gt: 0 } },
      { projection: { _id: 1, name: 1, userId: 1, publicFloat: 1, boardMode: 1 } }
    )
    .toArray();
  const riskPct = boardModeEffects({ mode: "none", isPublic: true }).regulatoryRiskPct;
  for (const corp of corpModeQuery) {
    if (!corp.userId) continue;
    const seed = `${corp._id.toString()}:${turn}`;
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const bucket = (hash >>> 0) % 100;
    if (bucket < riskPct) {
      notifications.push({
        userId: corp.userId,
        type: "system",
        title: `Regulatory notice: ${corp.name ?? "Corporation"}`,
        message:
          "Public companies operating without a board of directors face added regulatory scrutiny and reduced investor trust.",
        metadata: {
          corporationId: corp._id.toString(),
          boardMode: resolveBoardMode(corp.boardMode),
        },
      });
    }
  }

  if (ops.length > 0) {
    await corporationsCollection(db).bulkWrite(ops);
  }
  if (oustedEvents.length > 0) {
    const oustedCorpIds = [
      ...new Map(oustedEvents.map((event) => [event.corp._id.toString(), event.corp._id])).values(),
    ];
    await corporationCeoVotesCollection(db).deleteMany({
      corporationId: { $in: oustedCorpIds },
    });
  }
  if (notifications.length > 0) {
    await createNotifications(notifications);
  }
  const ousterNewsPosts = oustedDetails.map(({ event, ceoName, corpName }) => {
    const news = buildCeoOusterNews(corpName, {
      ceoName,
      ayes: event.ayes,
      nos: event.nos,
      earningsHistory: event.corp.earningsHistory,
      sharePrice: event.corp.sharePrice,
      fundamentalSharePrice: event.corp.fundamentalSharePrice,
      liquidCapital: event.corp.liquidCapital,
      dividendRate: event.corp.dividendRate,
      financialDistressSinceTurn: event.corp.financialDistressSinceTurn,
      currentTurn: turn,
      ceoSalary: event.corp.ceoSalary,
      ceoInterim: event.corp.ceoInterim,
      formerCeoCanReturn: event.formerCeoCanReturn,
      seed: `${event.corp._id.toString()}:${turn}:${event.ceoId.toString()}`,
    });
    return { content: news.content, category: "general" as const, title: news.title };
  });
  if (ousterNewsPosts.length > 0) {
    try {
      await createSystemNewsPosts(ousterNewsPosts, { db });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const { event } of oustedDetails) {
        warnings.push(`CEO ouster news failed for ${event.corp._id.toString()}: ${message}`);
      }
    }
  }

  return { electionsResolved, agendaResolved, warnings };
}
