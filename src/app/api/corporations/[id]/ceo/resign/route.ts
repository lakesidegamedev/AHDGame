import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { closeCeoTenure } from "@/lib/corporations/ceoHistory";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationCeoVotesCollection } from "@/lib/db/repositories/corporationCeoVotes";
import type { Document } from "mongodb";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/ceo/resign
 * Current CEO resigns from the position. Leaves it vacant.
 */
export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/ceo/resign:${auth.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const db = await getDb();

    return await withAtomicEconomicCommand(db, async (db) => {
      const resolved = await resolveCorporation(db, id);
      if (!resolved.ok) return resolved.response;
      const { corporation } = resolved;

      // Only the current CEO can resign
      const ceoCheck = requireCeo(corporation, auth.user);
      if (ceoCheck) return ceoCheck;

      if (corporation.ceoVacant) {
        return errorResponse(400, "CEO position is already vacant");
      }

      const now = new Date();

      const vacated = await corporationsCollection(db).updateOne(
        {
          _id: corporation._id,
          ceoId: corporation.ceoId,
          userId: corporation.userId,
          ceoVacant: { $ne: true },
        },
        {
          $set: {
            ceoVacant: true,
            updatedAt: now,
          },
          $unset: { pendingCeoCharacterId: "", ceoVoteOpenedTurn: "" },
        }
      );

      if (vacated.matchedCount !== 1)
        return errorResponse(409, "CEO holder changed. Refresh and try again.");

      // Clear all CEO votes so the election starts fresh
      await corporationCeoVotesCollection<Document>(db).deleteMany({
        corporationId: corporation._id,
      });

      if (corporation.ceoId) {
        await closeCeoTenure(db, corporation._id, {
          holderId: corporation.ceoId,
          turn: await getCurrentTurn(db),
        });
      }

      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
