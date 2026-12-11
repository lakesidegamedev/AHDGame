/**
 * POST /api/admin/elections/[id]/reset-timers
 *
 * Resets startTime, primaryEndTime, and endTime relative to wall-clock now,
 * so the election runs fresh from this moment forward.
 *
 * Body (all optional):
 *   primaryHours  - primary phase length in hours  (default: 72)
 *   campaignHours - general campaign length in hours (default: 48)
 *
 * Total duration = primaryHours + campaignHours (default: 120h)
 *
 * Works even on a completed election, to restart a stuck or mis-timed
 * presidential election without respawning the whole cycle.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import type { Election } from "@/lib/db/types/election";
import { DEFAULT_DURATIONS } from "@/lib/elections/scheduling";
import { getGameTime } from "@/lib/time/gameTime";
import { electionsCollection } from "@/lib/db/repositories/elections";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const DEFAULT_PRIMARY_HOURS = DEFAULT_DURATIONS.president.primaryDurationHours;
const DEFAULT_CAMPAIGN_HOURS = DEFAULT_DURATIONS.president.generalDurationHours;

const resetTimersSchema = z.object({
  primaryHours: z.number().positive().optional(),
  campaignHours: z.number().positive().optional(),
});

// POST /api/admin/elections/[id]/reset-timers — Resets a presidential election's primary and general timers from the current wall-clock time.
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
    const election = await electionsCollection(db).findOne({ _id: electionObjectId });

    if (!election) {
      return errorResponse(404, "Election not found");
    }

    if (election.electionType !== "president") {
      return errorResponse(400, "Reset timers is only for presidential elections");
    }

    const parsed = await parseJsonBody(request, resetTimersSchema);
    const body = parsed.success ? parsed.data : {};
    const primaryHours = body.primaryHours ?? DEFAULT_PRIMARY_HOURS;
    const campaignHours = body.campaignHours ?? DEFAULT_CAMPAIGN_HOURS;

    const totalHours = primaryHours + campaignHours;
    const now = new Date();
    const primaryEndTime = new Date(now.getTime() + primaryHours * 3_600_000);
    const endTime = new Date(now.getTime() + totalHours * 3_600_000);
    // Turn bounds drive the turn-first resolver (1 turn = 1 hour): reset starts
    // at the current turn and runs the requested number of turns from there.
    const { currentTurn } = await getGameTime();

    await electionsCollection(db).updateOne(
      { _id: electionObjectId },
      {
        $set: {
          status: "active",
          startTime: now,
          primaryEndTime,
          endTime,
          startTurn: currentTurn,
          primaryEndTurn: currentTurn + primaryHours,
          endTurn: currentTurn + totalHours,
          primaryDurationHours: primaryHours,
          durationHours: totalHours,
          updatedAt: now,
        },
      }
    );

    return NextResponse.json({
      success: true,
      message: `Timers reset. Primary ends in ${primaryHours}h, general ends in ${totalHours}h.`,
      primaryHours,
      campaignHours,
      totalHours,
      startTime: now.toISOString(),
      primaryEndTime: primaryEndTime.toISOString(),
      endTime: endTime.toISOString(),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
