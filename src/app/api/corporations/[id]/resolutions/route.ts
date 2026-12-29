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
import { getCachedGameStateCore, getGameStateCore } from "@/lib/gameState";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Corporation, CorporationResolution } from "@/lib/db/types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { createNotifications } from "@/lib/notifications";
import {
  boardNotificationInputs,
  loadBoardRecipients,
  notifyBoardVoteOpened,
} from "@/lib/corporations/board/boardNotifications";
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

async function notifyClosedResolutions(
  db: Awaited<ReturnType<typeof getDb>>,
  corp: Corporation,
  before: CorporationResolution[],
  after: CorporationResolution[]
): Promise<void> {
  const newlyClosed = after.filter((resolution, index) => {
    const prior = before[index];
    return prior?.status === "open" && resolution.status !== "open";
  });
  if (newlyClosed.length === 0) return;
  const recipients = await loadBoardRecipients(db, [corp]);
  const inputs = newlyClosed.flatMap((resolution) =>
    boardNotificationInputs({
      recipients: recipients.get(corp._id.toString()) ?? [],
      type: "shareholder_proposal_resolved",
      title: `Shareholder resolution ${resolution.status === "passed" ? "passed" : "failed"}`,
      message: `Resolution "${resolution.title}" ${resolution.status === "passed" ? "passed" : "failed"} at ${corp.name}.`,
      metadata: {
        corporationId: corp._id.toString(),
        resolutionId: resolution.id,
        approved: resolution.status === "passed",
      },
    })
  );
  if (inputs.length > 0) await createNotifications(inputs, db);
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
        projection: {
          name: 1,
          userId: 1,
          ceoId: 1,
          ceoType: 1,
          boardOfDirectors: 1,
          shareholders: 1,
          resolutions: 1,
        },
      }),
      getCachedGameStateCore(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    const currentTurn = game?.currentTurn ?? 0;
    const before = corp.resolutions ?? [];
    const closed = closeExpiredResolutions(before, currentTurn);
    if (closed.changed) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        { $set: { resolutions: closed.resolutions } }
      );
      await notifyClosedResolutions(db, corp, before, closed.resolutions);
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
        projection: {
          name: 1,
          userId: 1,
          ceoId: 1,
          ceoType: 1,
          boardOfDirectors: 1,
          shareholders: 1,
          resolutions: 1,
        },
      }),
      getCharacterByUserId(db, user.userId),
      getGameStateCore(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    if (!character) return errorResponse(403, "A character is required to propose a resolution");
    const currentTurn = game?.currentTurn ?? 0;
    const before = corp.resolutions ?? [];
    const closed = closeExpiredResolutions(before, currentTurn);
    if (closed.changed) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        { $set: { resolutions: closed.resolutions } }
      );
      await notifyClosedResolutions(db, corp, before, closed.resolutions);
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
    await notifyBoardVoteOpened({
      db,
      corporation: corp,
      actorCharacterId: character._id.toHexString(),
      actorUserId: String(user.userId),
      title: `New shareholder resolution at ${corp.name}`,
      message: `${character.name} opened "${resolution.title}". Shareholders can vote for ${RESOLUTION_OPEN_TURNS} turns.`,
      metadata: { resolutionId: resolution.id },
    });
    return NextResponse.json({
      ok: true,
      resolution: view([...resolutions, resolution], currentTurn).at(-1),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
