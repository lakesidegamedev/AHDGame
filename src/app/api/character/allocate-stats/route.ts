import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireHumanSession } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Character } from "@/lib/db/types/character";
import { validateStatAllocation } from "@/lib/stats/validateStatAllocation";
import { suggestStatBuild, type SuggestBuildInput } from "@/lib/stats/suggestedBuild";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";

const allocateStatsSchema = z.object({
  stats: z.record(z.string(), z.number()),
});

/** Resolve the requesting user's active character. */
async function loadActiveCharacter(userId: string) {
  const db = await getDb();
  const userDoc = await usersCollection(db).findOne(
    { _id: new ObjectId(userId) },
    { projection: { activeCharacterId: 1 } }
  );
  const query = userDoc?.activeCharacterId
    ? { _id: userDoc.activeCharacterId, userId: new ObjectId(userId) }
    : { userId: new ObjectId(userId) };
  const character = await charactersCollection(db).findOne(query, {
    projection: {
      _id: 1,
      donorBaseLevel: 1,
      "currencyBalances.campaign": 1,
      funds: 1,
      favorability: 1,
      politicalInfluence: 1,
      currentOffice: 1,
      careerHistory: 1,
      statsAllocated: 1,
    },
  });
  return { db, character };
}

/** Derive a suggested build from cheap character signals + CEO corp count. */
async function buildSuggestion(
  db: Awaited<ReturnType<typeof getDb>>,
  character: Character
): Promise<ReturnType<typeof suggestStatBuild>> {
  const corpsOwned = await corporationsCollection(db).countDocuments({
    ceoId: character._id,
    $or: [{ ceoType: "character" }, { ceoType: { $exists: false } }],
  });
  const input: SuggestBuildInput = {
    corpsOwned,
    isCeo: corpsOwned > 0,
    donorBaseLevel: character.donorBaseLevel ?? 0,
    campaignFunds: character.currencyBalances?.campaign ?? character.funds ?? 0,
    favorability: character.favorability ?? 0,
    politicalInfluence: character.politicalInfluence ?? 0,
    hasOffice: character.currentOffice != null,
    careerLength: character.careerHistory?.length ?? 0,
  };
  return suggestStatBuild(input);
}

// GET /api/character/allocate-stats: suggested 28-point build for the
// active character; pre-fills the grandfather allocation modal.
// Auth: requireHumanSession. Errors: 401, 404, 409.
async function handleGET(request: Request) {
  try {
    const auth = await requireHumanSession(request);
    if (!auth.ok) return auth.response;

    const { db, character } = await loadActiveCharacter(auth.user.userId);
    if (!character) {
      return errorResponse(404, "Character not found");
    }
    if (character.statsAllocated) {
      return errorResponse(409, "Stats already allocated.");
    }

    const suggestion = await buildSuggestion(db, character);
    return NextResponse.json({ suggestion });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);

// POST /api/character/allocate-stats — Commits a one-time 28-point stat allocation
// for a grandfathered character.
// Auth: requireHumanSession. Errors: 400, 401, 404, 409, 429.
export async function POST(request: Request) {
  try {
    const auth = await requireHumanSession(request);
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/character/allocate-stats:${auth.user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, allocateStatsSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const validation = validateStatAllocation(parsed.data.stats);
    if (!validation.ok) {
      return errorResponse(400, validation.error);
    }

    const { db, character } = await loadActiveCharacter(auth.user.userId);
    if (!character) {
      return errorResponse(404, "Character not found");
    }
    if (character.statsAllocated) {
      return errorResponse(409, "Stats already allocated.");
    }

    // Atomic guard: only allocate if still unallocated (prevents double-submit).
    const result = await charactersCollection(db).updateOne(
      { _id: character._id, statsAllocated: { $ne: true } },
      {
        $set: {
          stats: validation.stats,
          statsAllocated: true,
          statXp: {},
          debateDecayAnchor: new Date(),
          updatedAt: new Date(),
        },
      }
    );
    if (result.matchedCount === 0) {
      return errorResponse(409, "Stats already allocated.");
    }

    return NextResponse.json({ success: true, stats: validation.stats });
  } catch (error) {
    return handleRouteError(error);
  }
}
