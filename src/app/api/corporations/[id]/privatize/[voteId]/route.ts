import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { resolvePrivatizationVote } from "@/lib/corporations/commands/privatization/resolvePrivatizationVote";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import type { CorporationPrivatizationVote } from "@/lib/db/types/corporationPrivatizationVote";
import { corporationPrivatizationVotesCollection } from "@/lib/db/repositories/corporationPrivatizationVotes";

interface RouteParams {
  params: Promise<{ id: string; voteId: string }>;
}

/**
 * GET /api/corporations/[id]/privatize/[voteId]
 * Returns the current state of a privatization vote. Triggers lazy resolution
 * if the vote is past its deadline (matches the dissolutionInProgressAt /
 * bondSettlementInProgressAt pattern).
 */
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id, voteId } = await params;
    if (!ObjectId.isValid(voteId)) {
      return errorResponse(400, "Invalid vote id");
    }
    const db = await getDb();
    const turnGuard = await rejectDuringTurn(db);
    if (turnGuard) return turnGuard;
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    let vote = await corporationPrivatizationVotesCollection(db).findOne({
      _id: new ObjectId(voteId),
      corporationId: corporation._id,
    });
    if (!vote) return errorResponse(404, "Vote not found");

    const gameState = await gameStateCollection<{
      _id: string;
      currentTurn?: number;
      stockHoldingTaxStartTurn?: number;
    }>(db).findOne(
      { _id: "current" },
      { projection: { _id: 1, currentTurn: 1, stockHoldingTaxStartTurn: 1 } }
    );
    const currentTurn = gameState?.currentTurn ?? 0;

    if (vote.status === "open" && currentTurn > vote.deadlineAtTurn) {
      const forex = await isForexEnabled();
      await resolvePrivatizationVote({
        db,
        vote,
        currentTurn,
        forexEnabled: forex,
        stockTaxActive:
          gameState?.stockHoldingTaxStartTurn !== undefined &&
          currentTurn >= gameState.stockHoldingTaxStartTurn,
      });
      vote = await corporationPrivatizationVotesCollection(db).findOne({ _id: vote._id });
      if (!vote) return errorResponse(404, "Vote not found");
    }

    const tally = (vote.votes ?? []).reduce(
      (acc, v) => {
        if (v.vote === "yes") acc.yes += v.voteShares;
        else acc.no += v.voteShares;
        return acc;
      },
      { yes: 0, no: 0 }
    );

    return NextResponse.json({
      vote: {
        _id: vote._id.toString(),
        status: vote.status,
        openedAtTurn: vote.openedAtTurn,
        deadlineAtTurn: vote.deadlineAtTurn,
        lockedBuyoutPrice: vote.lockedBuyoutPrice,
        lockedBuyoutCurrency: vote.lockedBuyoutCurrency,
        totalReservedCash: vote.totalReservedCash,
        votes: vote.votes.map((v) => ({
          characterId: v.characterId?.toString(),
          corporationId: v.corporationId?.toString(),
          voteShares: v.voteShares,
          vote: v.vote,
          castAt: v.castAt,
        })),
        tally,
        resolvedAt: vote.resolvedAt,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
