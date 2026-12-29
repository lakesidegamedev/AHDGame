/**
 * POST /api/admin/elections/[id]/resolve
 * Admin: Force-resolve a single election (mark completed, run resolution).
 * Only for elections past primary (in general phase).
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getGameTime } from "@/lib/time/gameTime";
import { resolveGeneralElections } from "@/lib/elections/resolution/electionResolution";
import { initElectionVoteTally } from "@/lib/elections/engine/tallyInitialization";
import { initPresidentVoteTally } from "@/lib/elections/presidential/presidentialElectionEngine";
import { isPrimaryEnded } from "@/lib/elections/phases";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/admin/elections/[id]/resolve — Force-resolves a single election that is past its primary phase, marking it completed and running resolution logic.
// Auth: requireAdmin
// Errors: 400, 403, 404
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id: electionId } = await params;
    let electionObjectId: ObjectId;
    try {
      electionObjectId = new ObjectId(electionId);
    } catch {
      return errorResponse(400, "Invalid election ID");
    }

    const db = await getDb();
    // Use game-clock effective-now + current turn for the primary-phase guard
    // so an admin resolving via this route gets the same answer the cron would.
    const gameTime = await getGameTime();
    const now = gameTime.effectiveNow;
    const { currentTurn } = gameTime;

    const election = await electionsCollection(db).findOne({
      _id: electionObjectId,
    });

    if (!election) {
      return errorResponse(404, "Election not found");
    }

    if (election.status === "completed") {
      return errorResponse(400, "Election is already completed");
    }

    // Must be past primary (in general phase) — turn-first with Date fallback.
    if (!isPrimaryEnded(election, currentTurn, gameTime)) {
      return errorResponse(
        400,
        "Cannot resolve: election is still in primary phase. End primary first."
      );
    }

    // Ensure vote tally exists (init if missing so resolution can run)
    const tally = await electionVoteTalliesCollection(db).findOne({ electionId: electionObjectId });
    if (!tally) {
      const candidates = await electionCandidatesCollection(db)
        .find({ electionId: electionObjectId, status: "active" })
        .toArray();
      if (election.electionType === "president") {
        await initPresidentVoteTally(electionObjectId, candidates);
      } else {
        await initElectionVoteTally(electionObjectId, candidates, election.state as string);
      }
    }

    // Mark as completed so resolveGeneralElections picks it up
    await electionsCollection(db).updateOne(
      { _id: electionObjectId },
      {
        $set: {
          status: "completed",
          endTime: now,
          endTurn: currentTurn,
          updatedAt: now,
        },
      }
    );

    const resolved = await resolveGeneralElections(now);

    return NextResponse.json({
      success: true,
      message: `Election resolved. ${resolved} election(s) processed.`,
      resolved,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
