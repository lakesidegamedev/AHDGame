/**
 * GET  /api/corporations/[id]/resolutions — advisory resolutions with tallies.
 * POST /api/corporations/[id]/resolutions — a shareholder proposes one.
 *
 * Advisory only: a passed resolution changes no cash, shares or office. Votes
 * are weighted by the share snapshot taken when the resolution opened, and
 * there are no proxies, so a vote can never carry more shares than it holds.
 */
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getGameState } from "@/lib/gameState";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Corporation, CorporationResolution } from "@/lib/db/types";
import {
  RESOLUTION_KINDS,
  RESOLUTION_OPEN_TURNS,
  canProposeResolution,
  resolutionKindLabel,
  tallyResolution,
} from "@/lib/corporations/resolutions/rules";

const proposeSchema = z.object({
  kind: z.enum(RESOLUTION_KINDS),
  title: z.string().min(8).max(120),
});

type Params = { params: Promise<{ id: string }> };

function snapshotShares(corp: Corporation): Record<string, number> {
  const snapshot: Record<string, number> = {};
  for (const holder of corp.shareholders ?? []) {
    if (!holder.characterId || holder.shares <= 0) continue;
    const id = holder.characterId.toHexString();
    snapshot[id] = (snapshot[id] ?? 0) + holder.shares;
  }
  return snapshot;
}

function view(corp: Corporation, currentTurn: number) {
  return (corp.resolutions ?? []).map((resolution) => {
    const tally = tallyResolution(resolution);
    const closed = currentTurn >= resolution.closesTurn;
    return {
      id: resolution.id,
      title: resolution.title,
      kind: resolution.kind,
      kindLabel: resolutionKindLabel(resolution.kind),
      proposerName: resolution.proposerName,
      openedTurn: resolution.openedTurn,
      closesTurn: resolution.closesTurn,
      open: resolution.status === "open" && !closed,
      outcome:
        closed || resolution.status !== "open" ? (tally.passed ? "passed" : "failed") : "open",
      tally,
      votes: resolution.votes,
    };
  });
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid corporation id");
    const db = await getDb();
    const [corp, game] = await Promise.all([
      db.collection<Corporation>("corporations").findOne({ _id: new ObjectId(id) }),
      getGameState(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    return NextResponse.json({ resolutions: view(corp, game?.currentTurn ?? 0) });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid corporation id");
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to propose a resolution");
    const limit = checkRateLimit(`corp:resolution:${user.userId}`, 5, 3_600_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, proposeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const [corp, character, game] = await Promise.all([
      db.collection<Corporation>("corporations").findOne({ _id: new ObjectId(id) }),
      getCharacterByUserId(db, user.userId),
      getGameState(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    if (!character) return errorResponse(403, "A character is required to propose a resolution");
    const characterId = character._id.toHexString();
    const shares = snapshotShares(corp);
    const hasOpen = (corp.resolutions ?? []).some((r) => r.status === "open");
    if (
      !canProposeResolution(
        Object.entries(shares).map(([holderId, held]) => ({ characterId: holderId, shares: held })),
        characterId,
        hasOpen
      )
    ) {
      return errorResponse(
        409,
        hasOpen
          ? "This corporation already has an open resolution"
          : "Only shareholders may propose a resolution"
      );
    }

    const currentTurn = game?.currentTurn ?? 0;
    const resolution: CorporationResolution = {
      id: randomUUID(),
      title: parsed.data.title,
      kind: parsed.data.kind,
      proposerCharacterId: character._id,
      proposerName: character.name,
      openedTurn: currentTurn,
      closesTurn: currentTurn + RESOLUTION_OPEN_TURNS,
      status: "open",
      votes: {},
      snapshotShares: shares,
      snapshotTotalShares: Object.values(shares).reduce((sum, n) => sum + n, 0),
    };
    const updated = await db
      .collection<Corporation>("corporations")
      .updateOne({ _id: corp._id }, { $push: { resolutions: resolution } });
    if (updated.modifiedCount !== 1) return errorResponse(409, "Could not open the resolution");
    return NextResponse.json({
      ok: true,
      resolution: view(
        { ...corp, resolutions: [...(corp.resolutions ?? []), resolution] },
        currentTurn
      ).at(-1),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
