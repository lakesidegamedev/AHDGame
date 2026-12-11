/**
 * GET  /api/corporations/[id]/resolutions — advisory resolutions with tallies.
 * POST /api/corporations/[id]/resolutions — a shareholder proposes one.
 *
 * Advisory only: a passed resolution changes no cash, shares or office. Votes
 * are weighted by the share snapshot taken when the resolution opened, and
 * there are no proxies, so a vote can never carry more shares than it holds.
 * Expired resolutions are closed on read and before a proposal, and a
 * corporation gets at most one proposal per twelve-turn quarter.
 */
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getGameState } from "@/lib/gameState";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Corporation, CorporationResolution } from "@/lib/db/types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import {
  RESOLUTION_KINDS,
  RESOLUTION_OPEN_TURNS,
  canProposeResolution,
  closeExpiredResolutions,
  isResolutionOpen,
  resolutionKindLabel,
  resolutionQuarter,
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
    if (holder.shares <= 0) continue;
    if (holder.characterId) {
      const id = holder.characterId.toHexString();
      snapshot[id] = (snapshot[id] ?? 0) + holder.shares;
    } else if (holder.corporationId) {
      const id = `corp:${holder.corporationId.toHexString()}`;
      snapshot[id] = (snapshot[id] ?? 0) + holder.shares;
    }
  }
  return snapshot;
}

function view(resolutions: CorporationResolution[], currentTurn: number) {
  return resolutions.map((resolution) => {
    const tally = tallyResolution(resolution);
    const open = isResolutionOpen(resolution, currentTurn);
    return {
      id: resolution.id,
      title: resolution.title,
      kind: resolution.kind,
      kindLabel: resolutionKindLabel(resolution.kind),
      proposerName: resolution.proposerName,
      openedTurn: resolution.openedTurn,
      closesTurn: resolution.closesTurn,
      open,
      outcome: open
        ? "open"
        : resolution.status === "open"
          ? tally.passed
            ? "passed"
            : "failed"
          : resolution.status,
      tally,
      votes: resolution.votes,
    };
  });
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const query = corporationQueryFromParamId(id);
    if (!query) return errorResponse(400, "Invalid corporation id");
    const db = await getDb();
    const [corp, game] = await Promise.all([
      corporationsCollection(db).findOne(query, {
        projection: { shareholders: 1, resolutions: 1 },
      }),
      getGameState(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    const currentTurn = game?.currentTurn ?? 0;
    const closed = closeExpiredResolutions(corp.resolutions ?? [], currentTurn);
    if (closed.changed) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        { $set: { resolutions: closed.resolutions } }
      );
    }
    return NextResponse.json({ resolutions: view(closed.resolutions, currentTurn) });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    const query = corporationQueryFromParamId(id);
    if (!query) return errorResponse(400, "Invalid corporation id");
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to propose a resolution");
    const limit = checkRateLimit(`corp:resolution:${user.userId}`, 5, 3_600_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, proposeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const [corp, character, game] = await Promise.all([
      corporationsCollection(db).findOne(query, {
        projection: { shareholders: 1, resolutions: 1 },
      }),
      getCharacterByUserId(db, user.userId),
      getGameState(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    if (!character) return errorResponse(403, "A character is required to propose a resolution");
    const currentTurn = game?.currentTurn ?? 0;
    const closed = closeExpiredResolutions(corp.resolutions ?? [], currentTurn);
    if (closed.changed) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        { $set: { resolutions: closed.resolutions } }
      );
    }

    const characterId = character._id.toHexString();
    const shares = snapshotShares(corp);
    const holdings = Object.entries(shares).map(([holderId, held]) => ({
      characterId: holderId,
      shares: held,
    }));
    if (!canProposeResolution(holdings, characterId, closed.resolutions, currentTurn)) {
      const hasOpen = closed.resolutions.some((r) => isResolutionOpen(r, currentTurn));
      const sameQuarter = closed.resolutions.some(
        (r) => resolutionQuarter(r.openedTurn) === resolutionQuarter(currentTurn)
      );
      return errorResponse(
        409,
        hasOpen
          ? "This corporation already has an open resolution"
          : sameQuarter
            ? "This corporation already had a resolution this quarter"
            : "Only shareholders may propose a resolution"
      );
    }

    const resolutions = closed.resolutions;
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
    const updated = await corporationsCollection(db).updateOne(
      { _id: corp._id },
      { $push: { resolutions: resolution } }
    );
    if (updated.modifiedCount !== 1) return errorResponse(409, "Could not open the resolution");
    return NextResponse.json({
      ok: true,
      resolution: view([...resolutions, resolution], currentTurn).at(-1),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
