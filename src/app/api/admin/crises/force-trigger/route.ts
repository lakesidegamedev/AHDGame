import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { forceSpawnCrisis } from "@/lib/crises/autoCrisisSpawn";
import { openTechGridCascadeChain } from "@/lib/crises/crisisChain";
import {
  TECH_GRID_CASCADE_FROM_YEAR,
  TECH_GRID_CASCADE_UNTIL_YEAR,
} from "@/lib/crises/rules/techGridCascade";
import { COUNTRY_ORDER } from "@/lib/constants/countries";
import type { CountryId } from "@/lib/constants/countries";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { Document } from "mongodb";

const bodySchema = z.union([
  z.object({
    action: z.literal("cascade-start"),
  }),
  z.object({
    templateKey: z.string().min(1),
    countryId: z.enum(COUNTRY_ORDER as [CountryId, ...CountryId[]]).optional(),
  }),
]);

/**
 * POST /api/admin/crises/force-trigger
 * Immediately spawn an auto-crisis template (disaster / condition / random),
 * bypassing cooldown and trigger conditions, or launch the 4-stage Tech Grid
 * Cascade chain when `{ action: "cascade-start" }` is posted.
 * Auth: requireAdmin
 */
export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const gameState = await gameStateCollection<Document>(db).findOne({ _id: "current" } as never);
    const currentTurn = (gameState as { currentTurn?: number } | null)?.currentTurn ?? 1;
    const currentYear = (gameState as { currentYear?: number } | null)?.currentYear;

    if ("action" in parsed.data && parsed.data.action === "cascade-start") {
      const cascade = await openTechGridCascadeChain(db, currentTurn, currentYear);
      if (!cascade.started) {
        const message =
          cascade.reason === "already_started"
            ? `The Tech Grid Cascade has already been started in this world (stage ${cascade.rung}).`
            : `Tech Grid Cascade runs from ${TECH_GRID_CASCADE_FROM_YEAR} to ${TECH_GRID_CASCADE_UNTIL_YEAR}. This world is in ${currentYear ?? "an unknown year"}.`;
        return NextResponse.json({ started: false, reason: cascade.reason, message });
      }
      return NextResponse.json({
        started: true,
        rung: cascade.rung,
        crisisId: cascade.crisisId,
        message:
          "Tech Grid Cascade started at Stage 1 (Geomagnetic and Orbital Surge). Stages 2 to 4 will advance automatically as each stage expires.",
      });
    }

    const result = await forceSpawnCrisis(
      db,
      parsed.data.templateKey,
      currentTurn,
      parsed.data.countryId
    );
    if (!result.ok) {
      return errorResponse(400, result.error);
    }

    return NextResponse.json({ success: true, crisisId: result.crisisId });
  } catch (err) {
    return handleRouteError(err);
  }
}
