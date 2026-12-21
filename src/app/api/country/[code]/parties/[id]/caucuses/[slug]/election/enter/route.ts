import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { caucusChairCandidatesCollection } from "@/lib/db/repositories/caucusChairCandidates";
import { resolveEligibleCaucusChairContext } from "@/lib/parties/caucusChairEligibility";

const bodySchema = z.object({
  withdraw: z.boolean().optional(),
});

// POST /api/country/[code]/parties/[id]/caucuses/[slug]/election/enter - Enter or withdraw from the caucus chair election
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 409
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string; slug: string }> }
) {
  try {
    const { code, id, slug } = await params;

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const ctx = await resolveEligibleCaucusChairContext(db, {
      code,
      id,
      slug,
      character: auth.user.character,
      membershipError: "Only active caucus members may run for chair.",
      cooldownError:
        "New characters can't run in caucus chair elections for 24 hours. Try again later.",
      tenureActionLabel: "run for leadership",
    });
    if (!ctx.ok) return ctx.response;
    const { caucus, election } = ctx;

    const now = new Date();
    const existing = await caucusChairCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: auth.user.character._id,
      status: "active",
    });

    if (parsed.data.withdraw) {
      if (!existing) {
        return errorResponse(404, "You are not currently a candidate in this election.");
      }
      await caucusChairCandidatesCollection(db).updateOne(
        { _id: existing._id },
        { $set: { status: "withdrawn" } }
      );
      return NextResponse.json({
        success: true,
        message: "Withdrew from the caucus chair election.",
      });
    }

    if (existing) {
      return errorResponse(409, "You are already a candidate in this election.");
    }

    await caucusChairCandidatesCollection(db).insertOne({
      _id: new ObjectId(),
      electionId: election._id,
      caucusId: caucus._id,
      characterId: auth.user.character._id,
      characterName: auth.user.character.name,
      status: "active",
      enteredAt: now,
    });

    return NextResponse.json({
      success: true,
      message: "Declared your candidacy for Caucus Chair.",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
