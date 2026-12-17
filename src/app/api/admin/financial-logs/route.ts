// GET /api/admin/financial-logs — paginated, filterable financial transaction log
// Auth: requireAdmin
// Errors: 400, 403
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { buildTxLogFilter, queryTxLog } from "@/lib/financialTxLog/queryLogs";
import type { GameState } from "@/lib/db/types/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

export async function GET(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const built = buildTxLogFilter(searchParams);
    if (!built.ok) return errorResponse(400, built.error);

    const db = await getDb();
    const [result, gameState] = await Promise.all([
      queryTxLog(db, built.filter, built.limit),
      gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    ]);
    // Expose currentTurn so the admin panel's window-preset dropdown can
    // resolve "Last 168 turns" → turnMin without an extra fetch.
    return NextResponse.json({ ...result, currentTurn: gameState?.currentTurn ?? 0 });
  } catch (error) {
    return handleRouteError(error);
  }
}
