import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { badRequest, handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { submitDebateStrategies } from "@/lib/debate/debateSessionLifecycle";
import { DEBATE_STRATEGIES } from "@/lib/debate/debateScoring";
import { submitPresidentialPolicyDebate } from "@/lib/debate/presidentialPolicyDebates";
import { PRESIDENTIAL_POLICY_DEBATE_PHASES } from "@/lib/debate/rules/presidentialPolicyDebates";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const bodySchema = z.object({
  // Debates are one-pick: exactly one strategy per side.
  strategies: z.array(z.enum(DEBATE_STRATEGIES)).length(1, "Pick exactly one strategy"),
});

const policyPosition = z.union([z.literal(-4), z.literal(0), z.literal(4)]);
const policySchema = z.object({
  phase: z.enum(PRESIDENTIAL_POLICY_DEBATE_PHASES),
  economic: policyPosition,
  social: policyPosition,
});

// POST /api/debates/[id]/strategies — submit the caller's debate strategy picks.
// Resolves immediately if both sides are now ready. Auth: human + character.
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw badRequest("Invalid debate id");

    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/debates/[id]/strategies:${auth.user.userId}`, 30, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (new URL(request.url).searchParams.get("view") === "presidential-policy") {
      const parsed = await parseJsonBody(request, policySchema);
      if (!parsed.success) return errorResponse(parsed.status, parsed.error);
      const { phase, economic, social } = parsed.data;
      const accepted = await submitPresidentialPolicyDebate(
        await getDb(),
        new ObjectId(id),
        auth.user.character._id,
        phase,
        { economic, social }
      );
      return accepted
        ? NextResponse.json({ success: true })
        : errorResponse(409, "This debate is closed or you no longer have an active candidacy.");
    }

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const result = await submitDebateStrategies(
      db,
      new ObjectId(id),
      auth.user.character._id,
      parsed.data.strategies as (typeof DEBATE_STRATEGIES)[number][],
      new Date()
    );

    if (!result.ok) {
      return errorResponse(result.status, result.error);
    }

    return NextResponse.json({
      success: true,
      resolved: result.resolved,
      outcome: result.resolved ? (result.session.outcome ?? null) : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
