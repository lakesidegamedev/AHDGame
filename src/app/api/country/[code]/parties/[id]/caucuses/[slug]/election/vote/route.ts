import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { caucusChairVotesCollection } from "@/lib/db/repositories/caucusChairVotes";
import { caucusChairCandidatesCollection } from "@/lib/db/repositories/caucusChairCandidates";
import { resolveEligibleCaucusChairContext } from "@/lib/parties/caucusChairEligibility";

const bodySchema = z
  .object({
    candidateId: z
      .string()
      .regex(/^[0-9a-fA-F]{24}$/, "Candidate id must be a valid ObjectId")
      .optional(),
    withdraw: z.boolean().optional(),
  })
  .refine((value) => value.withdraw === true || !!value.candidateId, {
    message: "Candidate id is required unless withdrawing your vote.",
    path: ["candidateId"],
  });

// POST /api/country/[code]/parties/[id]/caucuses/[slug]/election/vote — Cast or change a vote in the caucus chair election
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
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
      membershipError: "Only active caucus members may vote in this election.",
      cooldownError:
        "New characters can't vote in caucus chair elections for 24 hours. Try again later.",
      includeUnblockAt: true,
      tenureActionLabel: "vote in leadership elections",
    });
    if (!ctx.ok) return ctx.response;
    const { caucus, election } = ctx;

    const now = new Date();
    if (parsed.data.withdraw) {
      await caucusChairVotesCollection(db).deleteOne({
        electionId: election._id,
        voterId: auth.user.character._id,
      });

      return NextResponse.json({
        success: true,
        message: "Your caucus chair vote has been withdrawn.",
      });
    }

    const candidateOid = new ObjectId(parsed.data.candidateId!);
    const candidate = await caucusChairCandidatesCollection(db).findOne({
      electionId: election._id,
      characterId: candidateOid,
      status: "active",
    });
    if (!candidate) {
      return errorResponse(404, "Candidate not found or no longer active.");
    }

    await caucusChairVotesCollection(db).updateOne(
      { electionId: election._id, voterId: auth.user.character._id },
      {
        $set: {
          caucusId: caucus._id,
          candidateId: candidate.characterId,
          updatedAt: now,
        },
        $setOnInsert: {
          _id: new ObjectId(),
          electionId: election._id,
          voterId: auth.user.character._id,
          createdAt: now,
        },
      },
      { upsert: true }
    );

    return NextResponse.json({
      success: true,
      message: `Voted for ${candidate.characterName} in the caucus chair election.`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
