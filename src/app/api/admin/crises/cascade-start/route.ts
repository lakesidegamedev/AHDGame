/**
 * POST /api/admin/crises/cascade-start
 *
 * Start the 4-stage Tech Grid Cascade -> Continental Shock disaster chain on
 * demand. Rung 1 spawns immediately; subsequent rungs advance automatically as
 * each stage expires.
 *
 * Auth: requireAdmin. Errors: 403.
 */
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError } from "@/lib/api/errors";
import { getGameState } from "@/lib/gameState";
import { openTechGridCascadeChain } from "@/lib/crises/crisisChain";
import {
  TECH_GRID_CASCADE_FROM_YEAR,
  TECH_GRID_CASCADE_UNTIL_YEAR,
} from "@/lib/crises/rules/techGridCascade";

export async function POST() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const gameState = await getGameState(db);
    const result = await openTechGridCascadeChain(
      db,
      gameState?.currentTurn ?? 1,
      gameState?.currentYear
    );

    if (!result.started) {
      const message =
        result.reason === "already_started"
          ? `The Tech Grid Cascade has already been started in this world (stage ${result.rung}).`
          : `Tech Grid Cascade runs from ${TECH_GRID_CASCADE_FROM_YEAR} to ${TECH_GRID_CASCADE_UNTIL_YEAR}. This world is in ${gameState?.currentYear ?? "an unknown year"}.`;
      return NextResponse.json({ started: false, reason: result.reason, message });
    }

    return NextResponse.json({
      started: true,
      rung: result.rung,
      crisisId: result.crisisId,
      message:
        "Tech Grid Cascade started at Stage 1 (Geomagnetic and Orbital Surge). Stages 2 to 4 will advance automatically as each stage expires.",
    });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/admin/crises/cascade-start" });
  }
}
