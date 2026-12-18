import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseCharacterId } from "@/lib/utils/profileUrls";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { loadPublicFinancialDisclosures } from "@/lib/character/financialDisclosures";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

// GET /api/characters/[id]/disclosures - Returns a politician's public financial holdings and disclosed stock trades.
// Auth: public
// Errors: 400, 404
async function handleGET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const parsedId = parseCharacterId(id);
    if (!parsedId) {
      return errorResponse(400, "Invalid character ID");
    }

    const url = new URL(request.url);
    const parsedQuery = querySchema.safeParse({
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsedQuery.success) {
      return errorResponse(400, parsedQuery.error.issues[0]?.message ?? "Invalid query");
    }

    const db = await getDb();
    const character = await charactersCollection(db).findOne(
      parsedId.type === "sequential"
        ? { sequentialId: parsedId.value }
        : { _id: new ObjectId(parsedId.value) },
      { projection: { _id: 1, sequentialId: 1, name: 1, countryId: 1 } }
    );

    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const disclosures = await loadPublicFinancialDisclosures(db, {
      subjectKind: "character",
      subjectId: character._id,
      countryId: character.countryId ?? "US",
      tradeLimit: parsedQuery.data.limit,
    });

    return NextResponse.json({
      characterId: character._id.toString(),
      characterSequentialId: character.sequentialId ?? null,
      characterName: character.name,
      ...disclosures,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
