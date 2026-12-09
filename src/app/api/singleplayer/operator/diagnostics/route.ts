import { errorResponse } from "@/lib/api/errors";
import { NextResponse } from "next/server";
import { requireSingleplayer } from "@/lib/api/requireSingleplayer";
import { getDb } from "@/lib/mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Document } from "mongodb";

export async function GET(request: Request) {
  const denied = requireSingleplayer(request);
  if (denied) return denied;
  const db = await getDb();
  const [state, characters, corporations, parties] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, preset: 1, isProcessing: 1, singleplayerTurnMetrics: 1 } }
    ),
    charactersCollection(db).countDocuments({ retiredAt: { $exists: false } }),
    corporationsCollection(db).countDocuments(),
    politicalPartiesCollection<Document>(db).countDocuments(),
  ]);
  if (!state) return errorResponse(409, "No local world");
  return NextResponse.json(
    {
      turn: state.currentTurn,
      preset: state.preset ?? null,
      processing: state.isProcessing === true,
      counts: { characters, corporations, parties },
      lastTurn: state.singleplayerTurnMetrics
        ? {
            durationMs: state.singleplayerTurnMetrics.durationMs,
            warningCount: state.singleplayerTurnMetrics.warningCount,
          }
        : null,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
