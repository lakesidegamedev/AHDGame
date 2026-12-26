/**
 * GET /api/unions/leaderboard: player-run unions (vacant or led), ranked by
 * real membership then treasury (union dues v1). Read-only, no auth required
 * (mirrors other public leaderboards).
 *
 * `?country=XX` scopes the list to one country (the page defaults it to the
 * viewer's country). `availableCountries` is always returned so the page can
 * render its country switcher. No param -> all countries (fallback).
 */
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { loadUnionsLeaderboard } from "@/lib/unions/queries/leaderboard";

export async function GET(req: NextRequest) {
  try {
    const db = await getDb();
    const countryParam = req.nextUrl.searchParams.get("country");
    return NextResponse.json(await loadUnionsLeaderboard(db, countryParam));
  } catch (error) {
    return handleRouteError(error);
  }
}
