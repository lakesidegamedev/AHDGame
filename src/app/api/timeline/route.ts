import { NextResponse } from "next/server";
import { z } from "zod";
import { withNoStore } from "@/lib/api/withNoStore";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { badRequest, handleRouteError } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { loadPlayerTimeline } from "@/lib/timeline/loadPlayerTimeline";
import { filterTimelineItems, summarizeTimelineCounts } from "@/lib/timeline/rules/timelineRules";

const querySchema = z.object({
  role: z.enum(["all", "personal", "office", "corporation"]).default("all"),
  category: z.enum(["all", "politics", "markets", "construction", "government"]).default("all"),
  corporationId: z.string().default("all"),
  status: z
    .enum(["all", "action_required", "in_progress", "waiting", "stalled", "completed"])
    .default("all"),
});

// GET /api/timeline - Returns the authenticated player's unified milestone timeline.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 500
async function handleGET(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      role: url.searchParams.get("role") ?? undefined,
      category: url.searchParams.get("category") ?? undefined,
      corporationId: url.searchParams.get("corporationId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });
    if (!parsed.success) {
      throw badRequest(parsed.error.issues[0]?.message ?? "Invalid timeline filter");
    }

    const db = await getDb();
    const timeline = await loadPlayerTimeline(db, auth.user.userId);
    if (!timeline) {
      return NextResponse.json({
        currentTurn: 0,
        asOf: new Date().toISOString(),
        counts: summarizeTimelineCounts([]),
        corporations: [],
        items: [],
      });
    }

    const filtered = filterTimelineItems(timeline.items, parsed.data);
    return NextResponse.json({
      ...timeline,
      counts: summarizeTimelineCounts(filtered),
      items: filtered,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
