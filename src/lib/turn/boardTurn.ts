import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { shareholderVotingPower } from "@/lib/corporations/superShares";
import {
  BOARD_CHAIR_TERM_TURNS,
  chairTermExpired,
  resolveAgendaItem,
  tallyChairVotes,
} from "@/lib/corporations/board/rules";
import {
  DEFAULT_CEO_ALIGNMENT,
  boardConfidenceVoteEffect,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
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
          boardOfDirectors: 1,
          boardChairSeat: 1,
          boardChairTermStartTurn: 1,
          boardChairTermEndTurn: 1,
          boardChairVotes: 1,
          boardAgenda: 1,
          boardElectionCandidates: 1,
          boardElectionVotes: 1,
          boardRecallVotes: 1,
          shareholders: 1,
          totalShares: 1,
          dividendRate: 1,
          ceoType: 1,
          ceoPay: 1,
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

  for (const corp of corps) {
    const board = corp.boardOfDirectors ?? [];
    const seatCount = board.length;
    if (seatCount === 0) continue;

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

    // A candidate may only run for one seat. Historical duplicates (from the
    // old run-for-every-seat bug) collapse to the lowest seat number; the rest
    // are dropped so one person cannot win two seats.
    const seenCandidates = new Set<string>();
    const candidates = [...rawCandidates]
      .sort((a, b) => a.seat - b.seat)
      .filter((c) => {
        if (seenCandidates.has(c.characterId)) return false;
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

      // Tally votes per candidate, weighted by voter's shares
      const tally = new Map<string, number>();
      for (const c of seatCandidates) {
        tally.set(c.characterId, 0);
      }
      // Votes are keyed by voter characterId -> candidate characterId
      for (const [voterId, candidateId] of Object.entries(seatVotes)) {
        if (!tally.has(candidateId)) continue;
        const voterShares = shareholderByVoterId.get(voterId) ?? 0;
        const weight = Math.max(1, voterShares); // at least 1 vote per shareholder
        tally.set(candidateId, (tally.get(candidateId) ?? 0) + weight);
      }

      // Find winner (most votes, tie-break by shares)
      let winnerId: string | null = null;
      let maxVotes = -1;
      let maxShares = -1;
      for (const c of seatCandidates) {
        const v = tally.get(c.characterId) ?? 0;
        if (v > maxVotes || (v === maxVotes && c.shares > maxShares)) {
          maxVotes = v;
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
                [`boardOfDirectors.${seat}.votesReceived`]: maxVotes,
                updatedAt: new Date(),
              },
            },
          },
        });
        seatedAfter.set(seat, winnerId);
        seatedNamesAfter.set(seat, winner.name);
        electionsResolved++;

        if (corp.userId) {
          notifications.push({
            userId: corp.userId,
            type: "board_election_resolved",
            title: "Board election resolved",
            message: `${winner.name} has been elected to board seat ${seat + 1} of ${corp.name}.`,
            metadata: { corporationId: corp._id.toString(), seat, directorName: winner.name },
          });
        }
      }
    }

    // Resolve recall votes
    const recallVotes =
      (corp as { boardRecallVotes?: Record<string, Record<string, string>> }).boardRecallVotes ??
      {};
    for (const seat of seatsToResolve) {
      const seatRecallVotes = recallVotes[String(seat)] ?? {};
      if (Object.keys(seatRecallVotes).length === 0) continue;
      const seatObj = board.find((s) => s.seat === seat);
      if (!seatObj || !seatObj.directorName) continue;

      // Weight recall votes by shareholder shares (character and corp)
      const shareholderByVoterId2 = new Map<string, number>();
      for (const sh of corp.shareholders ?? []) {
        if (sh.characterId) {
          shareholderByVoterId2.set(sh.characterId.toString(), sh.shares ?? 0);
        } else if (sh.corporationId) {
          shareholderByVoterId2.set(`corp:${sh.corporationId.toString()}`, sh.shares ?? 0);
        }
      }
      let yesCount = 0;
      let noCount = 0;
      for (const [voterId, vote] of Object.entries(seatRecallVotes)) {
        const weight = Math.max(1, shareholderByVoterId2.get(voterId) ?? 0);
        if (vote === "yes") yesCount += weight;
        else if (vote === "no") noCount += weight;
      }
      const totalShares = (corp.shareholders ?? []).reduce((sum, sh) => sum + (sh.shares ?? 0), 0);
      const threshold = Math.ceil(totalShares * 0.5); // majority of shares

      if (yesCount >= threshold && yesCount > noCount) {
        // Recall succeeds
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

        if (corp.userId) {
          notifications.push({
            userId: corp.userId,
            type: "board_recall_resolved",
            title: "Director recalled",
            message: `${seatObj.directorName} has been recalled from board seat ${seat + 1} of ${corp.name}.`,
            metadata: { corporationId: corp._id.toString(), seat },
          });
        }
      }
    }

    // Board chair: half a director term, elected by seated directors.
    const chairSeat = (corp as { boardChairSeat?: number | null }).boardChairSeat ?? null;
    const chairTermEnd =
      (corp as { boardChairTermEndTurn?: number | null }).boardChairTermEndTurn ?? null;
    const chairVotes = (corp as { boardChairVotes?: Record<string, number> }).boardChairVotes ?? {};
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

    if (!chairStanding && Object.keys(chairVotes).length > 0) {
      const seatedBoard = [...seatedAfter.entries()].map(([seat, directorId]) => ({
        seat,
        directorCharacterId: directorId,
      }));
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
            update: { $set: { boardChairVotes: {}, updatedAt: new Date() } },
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
          }>;
        }
      ).boardAgenda ?? [];

    const filledSeats = board.filter((s) => s.directorName != null).length;
    const pendingItems = agenda.filter((a) => a.status === "pending");
    for (const item of pendingItems) {
      // Resolve if at least one turn has passed since proposal
      if (item.proposedTurn >= currentTurn) continue;

      // Require a quorum (majority of filled seats voting) and a majority of
      // yes over no votes. A single director cannot pass a change alone.
      const status = resolveAgendaItem({
        yesVotes: item.yesVotes,
        noVotes: item.noVotes,
        abstentions: item.abstentions,
        totalEligible: filledSeats > 0 ? filledSeats : board.length,
      });
      const approved = status === "approved";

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
      if (item.type === "ceo_confidence" && corp.ceoType === "npp" && corp.ceoPay) {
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

      ops.push({
        updateOne: {
          filter: { _id: corp._id, "boardAgenda.id": item.id },
          update: { $set: updateFields },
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

      if (corp.userId) {
        notifications.push({
          userId: corp.userId,
          type: "board_agenda_resolved",
          title: `Board agenda ${approved ? "approved" : "rejected"}`,
          message: `Agenda item "${item.title}" was ${approved ? "approved" : "rejected"} by the board of ${corp.name}.`,
          metadata: { corporationId: corp._id.toString(), agendaId: item.id, approved },
        });
      }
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

      if (corp.userId) {
        notifications.push({
          userId: corp.userId,
          type: "shareholder_proposal_resolved",
          title: `Shareholder proposal ${approved ? "passed" : "failed"}`,
          message: `Proposal "${proposal.title}" ${approved ? "passed" : "failed"} in ${corp.name}.`,
          metadata: { corporationId: corp._id.toString(), proposalId: proposal.id, approved },
        });
      }
    }

    // Clear election candidates, votes, and recall votes after resolution
    if (
      candidates.length > 0 ||
      Object.keys(votes).length > 0 ||
      Object.keys(recallVotes).length > 0
    ) {
      const clearSet: Record<string, unknown> = {
        boardElectionCandidates: [],
        boardElectionVotes: {},
        boardRecallVotes: {},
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

  if (ops.length > 0) {
    await corporationsCollection(db).bulkWrite(ops);
  }
  if (notifications.length > 0) {
    await createNotifications(notifications);
  }

  return { electionsResolved, agendaResolved, warnings };
}
