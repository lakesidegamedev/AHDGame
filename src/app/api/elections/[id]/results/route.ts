import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { conditionalJson } from "@/lib/api/conditionalJson";
import { withApiMetrics } from "@/lib/observability/apiMetrics";
import {
  buildResultsPayload,
  payloadFromSnapshot,
} from "@/lib/elections/liveResults/buildResultsPayload";
import {
  ELECTION_RESULT_SNAPSHOT_VERSION,
  type ElectionResultSnapshot,
} from "@/lib/db/types/electionResultSnapshot";
import type { Election } from "@/lib/db/types/election";
import type { GameState } from "@/lib/db/types/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionResultSnapshotsCollection } from "@/lib/db/repositories/electionResultSnapshots";

import { nppInfluenceAttemptsCollection } from "@/lib/db/repositories/nppInfluenceAttempts";

const ENDED_STATUSES = new Set(["completed", "resolved", "cancelled"]);

// GET /api/elections/[id]/results - Read-only, polling-optimized live results for one election.
// Auth: public (optional getAuthUser).
// Errors: 400, 403, 404
async function handleGet(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid election id");
    }

    const db = await getDb();
    const electionId = new ObjectId(id);
    if (new URL(request.url).searchParams.get("view") === "public-positions") {
      const attempts = await nppInfluenceAttemptsCollection(db)
        .find(
          { "publicElectionPosition.electionId": electionId, outcome: "success" },
          { projection: { publicElectionPosition: 1, createdAt: 1 } }
        )
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
      return conditionalJson(request, {
        positions: attempts.map((attempt) => ({
          id: attempt._id.toString(),
          ...attempt.publicElectionPosition,
          createdAt: attempt.createdAt,
        })),
      });
    }

    const [election, gameState, user] = await Promise.all([
      electionsCollection(db).findOne({ _id: electionId }),
      gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentTurn: 1,
            currentYear: 1,
            nextScheduledTurn: 1,
            pausedAt: 1,
            fastMode: 1,
            preset: 1,
          },
        }
      ),
      getAuthUser(),
    ]);

    const isAdmin = user?.isAdmin === true;
    if (!election) {
      return errorResponse(404, "Election not found");
    }

    // A finished race is served from its frozen snapshot, not recomputed.
    // Recomputation rebuilds the electoral-vote map from the CURRENT game year
    // and reads party names and colours live, so an old race would be scored
    // against a map that was never in force when it ran, under party identities
    // that may since have changed. See ElectionResultSnapshot for the detail.
    //
    // A snapshot whose schemaVersion this build does not recognise falls
    // through to live computation rather than rendering a shape it cannot read.
    if (ENDED_STATUSES.has(election.status)) {
      const snapshot = await electionResultSnapshotsCollection(db).findOne({
        electionId: election._id,
      });
      if (snapshot && snapshot.schemaVersion === ELECTION_RESULT_SNAPSHOT_VERSION) {
        return conditionalJson(
          request,
          payloadFromSnapshot(
            snapshot,
            {
              id: election._id.toString(),
              state: election.state,
              status: election.status,
              startTurn: election.startTurn ?? null,
              endTurn: election.endTurn ?? null,
            },
            { currentTurn: gameState?.currentTurn ?? 0, isAdmin }
          )
        );
      }
    }

    const body = await buildResultsPayload(db, election, gameState, {
      // Null means the live game year, which is what a poll on a running race
      // wants. Only a capture pins a specific year.
      apportionmentYear: null,
      isAdmin,
    });

    return conditionalJson(request, body);
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withApiMetrics("elections.results.GET", handleGet);
