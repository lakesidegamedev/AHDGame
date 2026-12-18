import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { z } from "zod";
import { createNotification } from "@/lib/notifications";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { isCorporationCeoVoteDuplicateKey } from "@/lib/elections/duplicateKey";
import type { Corporation } from "@/lib/db/types/corporation";
import { bulkFetchCharacterNames } from "@/lib/db/characterLookup";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { holdsAnyBondsInCorp } from "@/lib/bonds/ceoBondConflict";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationCeoVotesCollection } from "@/lib/db/repositories/corporationCeoVotes";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { ceoOusterCooldownRemaining } from "@/lib/corporations/board/ceoOusterRules";
import {
  dedupeCeoBallots,
  majorityCeoCandidate,
  tallyDirectorCeoBallots,
  type CeoBallot,
} from "@/lib/corporations/board/ceoVoteRules";
import { boardVoteMinTurns, boardVoteReady } from "@/lib/corporations/board/voteRules";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface CeoVote {
  _id: ObjectId;
  corporationId: ObjectId;
  voterCharacterId: ObjectId;
  voterCorporationId?: ObjectId | null;
  candidateCharacterId: ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const SOLE_OWNER_RECLAIM_THRESHOLD = 0.99;

function boardDirectorIds(corporation: Corporation): Set<string> {
  const ids = new Set<string>();
  for (const seat of corporation.boardOfDirectors ?? []) {
    if (seat.directorCharacterId) ids.add(seat.directorCharacterId.toString());
  }
  return ids;
}

/** One turn once every seated director has voted for a candidate, else six. */
function ceoVoteMinTurns(
  ballots: ReadonlyArray<CeoBallot>,
  directors: ReadonlySet<string>
): number {
  return boardVoteMinTurns({
    seatedDirectorIds: directors,
    voterIds: ballots
      .filter((ballot) => !ballot.voterIsCorporation && directors.has(ballot.voterKey))
      .map((ballot) => ballot.voterKey),
  });
}

function canSoleOwnerReclaim(
  corporation: Corporation,
  voterCharacterId: ObjectId,
  candidateCharacterId: ObjectId
): boolean {
  if (
    !corporation.isPrivate ||
    corporation.ceoVacant !== true ||
    !candidateCharacterId.equals(voterCharacterId) ||
    !(corporation.totalShares > 0)
  ) {
    return false;
  }
  const owned = (corporation.shareholders ?? [])
    .filter((sh) => sh.characterId?.equals(voterCharacterId))
    .reduce((sum, sh) => sum + Math.max(0, sh.shares), 0);
  return owned / corporation.totalShares >= SOLE_OWNER_RECLAIM_THRESHOLD;
}

function toCeoBallots(votes: CeoVote[]): CeoBallot[] {
  return votes.map((vote) => ({
    voterKey: (vote.voterCorporationId ?? vote.voterCharacterId).toString(),
    voterIsCorporation: Boolean(vote.voterCorporationId),
    candidateId: vote.candidateCharacterId.toString(),
    timestamp: (vote.updatedAt ?? vote.createdAt)?.getTime?.() ?? 0,
    tieId: vote._id?.toString() ?? "",
  }));
}

async function loadCeoBallots(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation
): Promise<CeoBallot[]> {
  const votes = await corporationCeoVotesCollection<CeoVote>(db)
    .find({ corporationId: corporation._id })
    .toArray();
  return dedupeCeoBallots(toCeoBallots(votes));
}

/** The sitting CEO's character id, or null when the seat is vacant or non-player. */
function seatedCeoId(corporation: Corporation): string | null {
  if (corporation.ceoVacant === true) return null;
  if (corporation.ceoType === "imperial" || corporation.ceoType === "npp") return null;
  return corporation.ceoId?.toString() ?? null;
}

/**
 * Reconcile `pendingCeoCharacterId` with the current leader.
 */
async function reconcilePendingCeo(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation,
  leaderId: string | null,
  now: Date,
  currentTurn: number,
  opts: {
    openedTurn: number | null;
    markOpenedTurn: boolean;
    clearOpenedTurn?: boolean;
    clearDeclinedCandidate?: boolean;
    minTurns?: number;
  }
): Promise<void> {
  const incumbentId = seatedCeoId(corporation);
  const prevPending = corporation.pendingCeoCharacterId?.toString() ?? null;
  const set: Record<string, unknown> = {};
  const unset: Record<string, ""> = {};

  if (opts.clearOpenedTurn) {
    unset.ceoVoteOpenedTurn = "";
  } else if (opts.markOpenedTurn) {
    set.ceoVoteOpenedTurn = opts.openedTurn ?? currentTurn;
  }
  if (opts.clearDeclinedCandidate && corporation.ceoDeclinedCandidateId) {
    unset.ceoDeclinedCandidateId = "";
  }

  let nextPending: string | null = prevPending;
  let offerLeader: string | null = null;

  if (leaderId && ceoOusterCooldownRemaining(corporation, leaderId, currentTurn) > 0) {
    nextPending = null;
  } else if (!leaderId || leaderId === incumbentId) {
    nextPending = null;
  } else if (!boardVoteReady(opts.openedTurn, currentTurn, opts.minTurns)) {
    nextPending = null;
  } else if (leaderId !== prevPending) {
    const leaderHoldsBonds = (
      await holdsAnyBondsInCorp(db, new ObjectId(leaderId), "characterId", corporation._id)
    ).holds;
    if (!leaderHoldsBonds) {
      nextPending = leaderId;
      offerLeader = leaderId;
    }
  }

  if (nextPending === null && prevPending) {
    unset.pendingCeoCharacterId = "";
  } else if (nextPending && nextPending !== prevPending) {
    set.pendingCeoCharacterId = new ObjectId(nextPending);
  }

  if (Object.keys(set).length > 0 || Object.keys(unset).length > 0) {
    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      {
        $set: { ...set, updatedAt: now },
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
      }
    );
  }

  if (!offerLeader) return;

  const leaderChar = await charactersCollection(db).findOne(
    { _id: new ObjectId(offerLeader) },
    { projection: { userId: 1, name: 1 } }
  );

  if (leaderChar?.userId) {
    await createNotification({
      userId: leaderChar.userId,
      type: "ceo_vote_offer",
      title: "CEO Position Offered",
      message: `The board of directors of ${corporation.name} has selected you as its top choice for CEO. Visit the corporation page to accept or decline the position.`,
      metadata: {
        corporationId: corporation._id.toString(),
        corporationSequentialId: corporation.sequentialId,
        corporationName: corporation.name,
      },
    });
  }
}

/**
 * POST /api/corporations/[id]/ceo/vote
 * Board directors cast one equal vote each for a CEO candidate. Candidates must
 * be in the HQ state and country, except the sitting CEO and a sole owner
 * reclaiming a vacant private seat. A board-ousted CEO is blocked for 48 turns.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/ceo/vote:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { character: voterCharacter } = auth.user;
    const { id } = await params;
    const parsed = await parseJsonBody(
      request,
      z.object({ candidateCharacterId: schemas.objectId })
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { candidateCharacterId } = parsed.data;

    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const directors = boardDirectorIds(corporation);
    if (!directors.has(voterCharacter._id.toString())) {
      return errorResponse(403, "Only board directors can vote for CEO");
    }

    const candidateOid = new ObjectId(candidateCharacterId);
    const candidate = await charactersCollection(db).findOne(
      { _id: candidateOid },
      { projection: { name: 1, userId: 1, homeState: 1, countryId: 1 } }
    );
    if (!candidate) {
      return errorResponse(404, "Candidate character not found");
    }

    const currentTurn = await getCurrentTurn(db);
    const cooldown = ceoOusterCooldownRemaining(corporation, candidateOid.toString(), currentTurn);
    if (cooldown > 0) {
      return errorResponse(
        403,
        `This person was removed as CEO by the board and cannot return for ${cooldown} more turns.`
      );
    }

    const isIncumbentCandidate = seatedCeoId(corporation) === candidateOid.toString();
    const isSoleOwnerReclaim = canSoleOwnerReclaim(corporation, voterCharacter._id, candidateOid);
    if (!isIncumbentCandidate && !isSoleOwnerReclaim) {
      if (candidate.homeState !== corporation.headquartersState) {
        return errorResponse(403, "Candidate must be located in the corporation's HQ state");
      }
      if (corporation.countryId && candidate.countryId !== corporation.countryId) {
        return errorResponse(403, "Candidate must be in the corporation's home country");
      }
    }

    const now = new Date();
    const upsertFilter = {
      corporationId: corporation._id,
      voterCharacterId: voterCharacter._id,
      voterCorporationId: null,
    };
    const voteSet = { candidateCharacterId: candidateOid, updatedAt: now };

    try {
      await corporationCeoVotesCollection<Omit<CeoVote, "_id">>(db).updateOne(
        upsertFilter,
        {
          $set: voteSet,
          $setOnInsert: {
            corporationId: corporation._id,
            voterCharacterId: voterCharacter._id,
            createdAt: now,
          },
        },
        { upsert: true }
      );
    } catch (error) {
      if (!isCorporationCeoVoteDuplicateKey(error)) {
        throw error;
      }
      await corporationCeoVotesCollection<Omit<CeoVote, "_id">>(db).updateOne(upsertFilter, {
        $set: voteSet,
      });
    }

    const ballots = await loadCeoBallots(db, corporation);
    const { counts, totalVotes } = tallyDirectorCeoBallots(ballots, directors);
    const leaderId = majorityCeoCandidate(counts, directors.size);
    const markOpenedTurn = corporation.ceoVoteOpenedTurn == null;
    const openedTurn = markOpenedTurn ? currentTurn : (corporation.ceoVoteOpenedTurn ?? null);
    await reconcilePendingCeo(db, corporation, leaderId, now, currentTurn, {
      openedTurn,
      markOpenedTurn,
      clearDeclinedCandidate: true,
      minTurns: ceoVoteMinTurns(ballots, directors),
    });

    return NextResponse.json({ success: true, totalVotes });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * GET /api/corporations/[id]/ceo/vote
 * Get equal-weight director vote tallies, the current user's vote, and the
 * corporation's interim eligibility for the Board tab.
 */
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const user = await getAuthUserWithCharacter();
    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ballots = await loadCeoBallots(db, corporation);
    const directors = boardDirectorIds(corporation);
    const { counts, totalVotes } = tallyDirectorCeoBallots(ballots, directors);

    const candidateIds = [...counts.keys()];
    const charMap = await bulkFetchCharacterNames(db, candidateIds, { includeAvatar: true });

    const tallies = [...counts.entries()]
      .map(([cid, count]) => ({
        characterId: cid,
        name: charMap.get(cid)?.name ?? "Unknown",
        sequentialId: charMap.get(cid)?.sequentialId,
        avatarUrl: charMap.get(cid)?.avatarUrl,
        votes: count,
      }))
      .sort((a, b) => b.votes - a.votes);

    let myVote: string | null = null;
    if (user?.character && directors.has(user.character._id.toString())) {
      const myBallot = ballots.find(
        (ballot) => !ballot.voterIsCorporation && ballot.voterKey === user.character!._id.toString()
      );
      myVote = myBallot?.candidateId ?? null;
    }

    const canAppointInterim =
      corporation.ceoVacant === true ||
      corporation.ceoInterim === true ||
      corporation.ceoId == null ||
      (corporation.ceoType === "npp" && corporation.caretakerCeo != null);

    return NextResponse.json({
      tallies,
      myVote,
      totalVotes,
      totalVoters: totalVotes,
      pendingCeoCharacterId: corporation.pendingCeoCharacterId?.toString() ?? null,
      ceoVoteOpenedTurn: corporation.ceoVoteOpenedTurn ?? null,
      ceoVoteMinTurns: ceoVoteMinTurns(ballots, directors),
      headquartersState: corporation.headquartersState,
      ceoCharacterId: seatedCeoId(corporation),
      ceoVacant: corporation.ceoVacant === true,
      ceoInterim: corporation.ceoInterim === true,
      canAppointInterim,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * DELETE withdraws the board director's CEO vote. Removing the last vote also
 * clears any pending offer.
 */
export async function DELETE(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/ceo/vote:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { character: voterCharacter } = auth.user;
    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const directors = boardDirectorIds(corporation);
    if (!directors.has(voterCharacter._id.toString())) {
      return errorResponse(403, "Only board directors can vote for CEO");
    }

    const deletion = await corporationCeoVotesCollection<CeoVote>(db).deleteMany({
      corporationId: corporation._id,
      voterCharacterId: voterCharacter._id,
      voterCorporationId: null,
    });

    if (deletion.deletedCount === 0) {
      return errorResponse(404, "You have no vote to withdraw");
    }

    const ballots = await loadCeoBallots(db, corporation);
    const { counts, totalVotes } = tallyDirectorCeoBallots(ballots, directors);
    const leaderId = majorityCeoCandidate(counts, directors.size);
    const currentTurn = await getCurrentTurn(db);
    await reconcilePendingCeo(db, corporation, leaderId, new Date(), currentTurn, {
      openedTurn: corporation.ceoVoteOpenedTurn ?? null,
      markOpenedTurn: false,
      clearOpenedTurn: totalVotes === 0,
      minTurns: ceoVoteMinTurns(ballots, directors),
    });

    return NextResponse.json({ success: true, totalVotes });
  } catch (error) {
    return handleRouteError(error);
  }
}
