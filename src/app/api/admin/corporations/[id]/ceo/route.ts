// POST /api/admin/corporations/[id]/ceo — appoint CEO by character ID
// DELETE /api/admin/corporations/[id]/ceo — vacate CEO position
// Auth: requireAdmin
// Errors: 403, 400, 404

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import type { GameState } from "@/lib/db/types/gameState";
import { openCeoTenure, closeCeoTenure } from "@/lib/corporations/ceoHistory";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const appointSchema = z.object({ characterId: z.string().length(24) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const parsed = await parseJsonBody(request, appointSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { characterId } = parsed.data;
    const db = await getDb();

    const corp = await corporationsCollection(db).findOne({ _id: new ObjectId(id) });
    if (!corp) throw notFound("Corporation not found");

    // Resolve the appointed character's owning user. The corp's `userId` is the
    // SSOT for CEO authorization (requireCeo) and private-data access
    // (shouldRedactCorporation), so it MUST be stamped here exactly like the
    // player-facing /ceo/accept flow. Without it an appointed CEO is treated as
    // an outsider and sees the redacted "private corporation" view.
    const character = await charactersCollection(db).findOne(
      { _id: new ObjectId(characterId) },
      { projection: { userId: 1 } }
    );
    if (!character) throw notFound("Character not found");

    // `ceoType` MUST be stamped, not left alone: corporationDetail resolves the
    // CEO from the collection named by `ceoType`. A stale "npp" renders "CEO
    // Vacant" while a live character sits in `ceoId`. Any caretaker record dies
    // with the handover; leaving it would let a later dismissal restore the old
    // caretaker over the one just appointed.
    await corporationsCollection(db).updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          ceoId: new ObjectId(characterId),
          ceoType: "character",
          userId: character.userId,
          ceoVacant: false,
          pendingCeoCharacterId: undefined,
          updatedAt: new Date(),
        },
        $unset: { ceoVacantSinceTurn: "", caretakerCeo: "" },
      }
    );

    await openCeoTenure(db, new ObjectId(id), {
      holderId: new ObjectId(characterId),
      ceoType: "character",
      turn: await getCurrentTurn(db),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();

    // Record the turn when the vacancy began
    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const currentTurn = gameState?.currentTurn ?? 0;

    // Capture the outgoing CEO before vacating so we can close their tenure.
    const outgoing = await corporationsCollection(db).findOne(
      { _id: new ObjectId(id) },
      { projection: { ceoId: 1 } }
    );

    const result = await corporationsCollection(db).updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          ceoVacant: true,
          ceoVacantSinceTurn: currentTurn,
          updatedAt: new Date(),
        },
      }
    );
    if (result.matchedCount === 0) throw notFound("Corporation not found");

    if (outgoing?.ceoId) {
      await closeCeoTenure(db, new ObjectId(id), { holderId: outgoing.ceoId, turn: currentTurn });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
