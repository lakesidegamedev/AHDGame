import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { castPoliticalGroupHeadVote } from "@/lib/pacs/commands/groups";

const schema = z.object({
  voter: z.enum(["character", "corporation"]),
  corporationId: z.string().min(1).optional(),
  candidateCharacterId: z.string().min(1),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const result = await castPoliticalGroupHeadVote(
      db,
      auth.user.character,
      new ObjectId(id),
      parsed.data
    );
    return NextResponse.json({
      success: true,
      headChanged: result.headChanged,
      winnerCharacterId: result.winnerCharacterId,
      headCharacterId: result.group.headCharacterId?.toString() ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
