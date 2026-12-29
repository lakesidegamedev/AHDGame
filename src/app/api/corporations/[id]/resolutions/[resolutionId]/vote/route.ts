/**
 * POST /api/corporations/[id]/resolutions/[resolutionId]/vote — cast an advisory
 * shareholder vote. Weight comes only from the snapshot shares; no proxies.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getGameStateCore } from "@/lib/gameState";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationQueryFromParamId } from "@/lib/api/corporations/resolveQuery";
import { isResolutionOpen, tallyResolution } from "@/lib/corporations/resolutions/rules";

const voteSchema = z.object({ vote: z.enum(["yes", "no"]) });

type Params = { params: Promise<{ id: string; resolutionId: string }> };

export async function POST(request: Request, { params }: Params) {
  try {
    const { id, resolutionId } = await params;
    const query = corporationQueryFromParamId(id);
    if (!query) return errorResponse(400, "Invalid corporation id");
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to vote");
    const limit = checkRateLimit(`corp:resolution:vote:${user.userId}`, 30, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, voteSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const [corp, character, game] = await Promise.all([
      corporationsCollection(db).findOne(query, {
        projection: { resolutions: 1, shareholders: 1 },
      }),
      getCharacterByUserId(db, user.userId),
      getGameStateCore(db),
    ]);
    if (!corp) return errorResponse(404, "Corporation not found");
    if (!character) return errorResponse(403, "A character is required to vote");
    const resolution = (corp.resolutions ?? []).find((r) => r.id === resolutionId);
    if (!resolution) return errorResponse(404, "Resolution not found");
    const currentTurn = game?.currentTurn ?? 0;
    if (!isResolutionOpen(resolution, currentTurn)) {
      return errorResponse(409, "This resolution is closed");
    }

    const characterKey = character._id.toHexString();
    const charShareholding = (corp.shareholders ?? []).some(
      (sh) => sh.characterId?.equals(character._id) && (sh.shares ?? 0) > 0
    );
    const managedCorps = await corporationsCollection(db)
      .find({ ceoId: character._id, ceoType: { $ne: "npp" } }, { projection: { _id: 1 } })
      .toArray();
    const holdingCorp = managedCorps.find((mc) =>
      (corp.shareholders ?? []).some(
        (sh) => sh.corporationId?.equals(mc._id) && (sh.shares ?? 0) > 0
      )
    );
    const hasSnapshot = (key: string) => (resolution.snapshotShares?.[key] ?? 0) > 0;
    const holdingKeys = managedCorps
      .map((mc) => `corp:${mc._id.toHexString()}`)
      .filter(hasSnapshot);
    const holderKeys = [...holdingKeys, characterKey];
    const existingVoterKey = holderKeys.find((key) => resolution.votes?.[key] !== undefined);
    let voterKey = existingVoterKey ?? null;
    if (!voterKey) {
      const preferredCorpKey = holdingCorp
        ? `corp:${holdingCorp._id.toHexString()}`
        : holdingKeys[0];
      if (charShareholding && hasSnapshot(characterKey)) {
        voterKey = characterKey;
      } else if (preferredCorpKey && hasSnapshot(preferredCorpKey)) {
        voterKey = preferredCorpKey;
      } else if (holdingKeys[0]) {
        voterKey = holdingKeys[0];
      } else if (hasSnapshot(characterKey)) {
        voterKey = characterKey;
      }
    }
    if (!voterKey || !hasSnapshot(voterKey)) {
      return errorResponse(403, "Only shareholders at the snapshot may vote");
    }

    const updated = await corporationsCollection(db).updateOne(
      {
        _id: corp._id,
        resolutions: {
          $elemMatch: { id: resolutionId, status: "open", closesTurn: { $gt: currentTurn } },
        },
      },
      {
        $set: {
          [`resolutions.$.votes.${voterKey}`]: parsed.data.vote,
        },
      }
    );
    if (updated.matchedCount !== 1) return errorResponse(409, "This resolution is closed");

    const votes = { ...resolution.votes, [voterKey]: parsed.data.vote };
    return NextResponse.json({
      ok: true,
      tally: tallyResolution({ ...resolution, votes }),
      myVote: parsed.data.vote,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
