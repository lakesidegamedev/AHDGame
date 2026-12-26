/**
 * PATCH /api/unions/[id]/bargaining/batch — apply accept, counter or escalate
 * to several open campaigns the union leads in one request. Every campaign
 * goes through the same command and treasury checks as the single-campaign
 * route; one refusal is reported without stopping the rest.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getDb } from "@/lib/mongodb";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { actOnBargainingCampaignAsUnion } from "@/lib/unions/commands/bargaining";

const termsSchema = z.object({
  wageLevel: z.number(),
  agreementDurationTurns: z.number().int(),
  noStrikeTurns: z.number().int(),
  pensionContributionRate: z.number().optional(),
  benefitsTier: z.enum(["basic", "standard", "comprehensive"]).optional(),
  workweekHours: z.number().int().optional(),
  severanceWeeks: z.number().int().optional(),
});

const bodySchema = z
  .object({
    campaignIds: z
      .array(z.string().regex(/^[a-f0-9]{24}$/i))
      .min(1)
      .max(20),
    action: z.enum(["accept", "counter", "escalate"]),
    terms: termsSchema.optional(),
  })
  .refine((body) => body.action !== "counter" || !!body.terms, {
    message: "Counter terms are required.",
    path: ["terms"],
  });

interface RouteParams {
  params: Promise<{ id: string }>;
}

type BatchRow =
  | { campaignId: string; ok: true; [key: string]: unknown }
  | { campaignId: string; ok: false; status: number; error: string };

export async function PATCH(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(
      `api/unions/[id]/bargaining/batch:${auth.user.userId}`,
      10,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { id } = await params;
    const db = await getDb();
    const character = await getCharacterByUserId(db, auth.user.userId);
    if (!character) return errorResponse(404, "Character not found");
    const currentTurn = await getCurrentTurn(db);
    const terms = parsed.data.action === "counter" ? parsed.data.terms : undefined;

    const results: BatchRow[] = [];
    for (const campaignId of [...new Set(parsed.data.campaignIds)]) {
      const result = await actOnBargainingCampaignAsUnion(
        db,
        character,
        id,
        campaignId,
        parsed.data.action,
        currentTurn,
        terms
      );
      results.push(
        result.ok
          ? { campaignId, ...result }
          : { campaignId, ok: false, status: result.status, error: result.error }
      );
    }
    const completed = results.filter((row) => row.ok).length;
    if (completed === 0) {
      const first = results[0];
      return errorResponse(
        first && !first.ok ? first.status : 400,
        first && !first.ok ? first.error : "No bargaining action was recorded."
      );
    }
    return NextResponse.json({ success: true, completed, results });
  } catch (error) {
    return handleRouteError(error);
  }
}
