import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { z } from "zod";
import type { GameState } from "@/lib/db/types/gameState";
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

const GAME_TIME_CACHE_TTL_MS = 5_000;
const GAME_TIME_CACHE_CONTROL = "public, s-maxage=5, stale-while-revalidate=10";

type GameTimePayload = {
  currentTurn: number;
  currentYear: number;
  isActive: boolean;
  iteration: GameState["iteration"] | null;
};

const gameTimeCache = createDbScopedCache<{ value: GameTimePayload; expiresAt: number }>();

export function clearGameTimeCache(db?: Db): void {
  if (db) gameTimeCache.delete(db);
  else gameTimeCache.clear();
}

// GET /api/game-time — Return current game state (turn, year, iteration)
// Auth: public
// Errors: none (returns defaults if no game state exists)
export async function GET() {
  const db = await getDb();
  const now = Date.now();
  const cached = gameTimeCache.peek(db);
  if (cached && cached.expiresAt > now) {
    return NextResponse.json(cached.value, {
      headers: { "Cache-Control": GAME_TIME_CACHE_CONTROL },
    });
  }

  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, currentYear: 1, isActive: 1, iteration: 1 } }
  );

  const payload: GameTimePayload = {
    currentTurn: gameState?.currentTurn ?? 1,
    currentYear: gameState?.currentYear ?? 2020,
    isActive: gameState?.isActive ?? false,
    iteration: gameState?.iteration ?? null,
  };
  gameTimeCache.set(db, { value: payload, expiresAt: now + GAME_TIME_CACHE_TTL_MS });

  return NextResponse.json(payload, {
    headers: { "Cache-Control": GAME_TIME_CACHE_CONTROL },
  });
}

const iterationSchema = z.object({
  iteration: z.object({
    type: z.enum(["Alpha", "Beta", "Iteration"]),
    number: z.number().int().min(1),
  }),
});

// PATCH /api/game-time — Update game iteration without resetting
// Auth: requireAdmin
// Errors: 400, 403
export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, iterationSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    // Maintain the global iteration registry alongside the current iteration so
    // generated wiki office pages always show every known iteration section.
    const current = await gameStateCollection(db).findOne({ _id: "current" });
    const { orderIterations } = await import("@/lib/wiki/officeIteration");
    const iterationHistory = orderIterations(current?.iterationHistory ?? [], [
      parsed.data.iteration,
    ]);
    await gameStateCollection(db).updateOne(
      { _id: "current" },
      { $set: { iteration: parsed.data.iteration, iterationHistory, updatedAt: new Date() } },
      { upsert: true }
    );
    clearGameTimeCache(db);

    return NextResponse.json({
      success: true,
      iteration: parsed.data.iteration,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
