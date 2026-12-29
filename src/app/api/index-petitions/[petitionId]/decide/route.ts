import { z } from "zod";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { getGameStateCore } from "@/lib/gameState";
import { resolveMergerAuthority } from "@/lib/corporations/mergerReview/authority";
import { decideListingPetition } from "@/lib/indexFunds/petitions/service";
import type { IndexListingPetition } from "@/lib/db/types/indexListingPetition";
import { indexListingPetitionsCollection } from "@/lib/db/repositories/indexListingPetitions";

/**
 * The committee rules on a petition.
 *
 * Authority is re-resolved here rather than trusted from the petition record:
 * the seat may have changed hands since it was filed, and it is whoever holds
 * the seat NOW who decides. The contribution was paid to whoever held it then,
 * which is a risk the petitioner takes.
 */

const DecideSchema = z.object({
  grant: z.boolean(),
});

interface RouteParams {
  params: Promise<{ petitionId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const { petitionId } = await params;
    if (!ObjectId.isValid(petitionId)) {
      return errorResponse(400, "Invalid petition ID");
    }

    const db = await getDb();
    const petition = await indexListingPetitionsCollection<IndexListingPetition>(db).findOne({
      _id: new ObjectId(petitionId),
    });
    if (!petition) return errorResponse(404, "Petition not found");

    const gameState = await getGameStateCore();
    const authority = await resolveMergerAuthority(
      db,
      petition.countryId,
      gameState?.currentYear ?? null
    );
    if (!authority?.holderCharacterId?.equals(auth.user.character._id)) {
      return errorResponse(403, "Only the seated officeholder can decide this petition");
    }

    const parsed = await parseJsonBody(request, DecideSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const result = await decideListingPetition({
      db,
      petition,
      decidedByCharacterId: auth.user.character._id,
      grant: parsed.data.grant,
      currentTurn: gameState?.currentTurn ?? 0,
    });
    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    return handleRouteError(e);
  }
}
