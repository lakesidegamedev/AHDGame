/**
 * POST /api/unions/[id]/endorse-batch — record the union's stance on several
 * active national bills in one request. Each bill is checked exactly as the
 * single-bill route checks it; a refusal on one bill is reported without
 * stopping the rest.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { endorseBill } from "@/lib/unions/commands/unionActions";

const bodySchema = z.object({
  items: z
    .array(
      z.object({
        billId: z.string().regex(/^[a-f0-9]{24}$/i),
        stance: z.enum(["endorse", "oppose"]),
      })
    )
    .min(1)
    .max(50),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

type BatchRow = { billId: string; ok: boolean; status?: number; error?: string };

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(
      `api/unions/[id]/endorse-batch:${auth.user.userId}`,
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

    const seen = new Set<string>();
    const results: BatchRow[] = [];
    for (const item of parsed.data.items) {
      if (seen.has(item.billId)) continue;
      seen.add(item.billId);
      const result = await endorseBill(db, character, id, item.billId, item.stance);
      results.push(
        result.ok
          ? { billId: item.billId, ok: true }
          : { billId: item.billId, ok: false, status: result.status, error: result.error }
      );
    }
    const completed = results.filter((row) => row.ok).length;
    if (completed === 0) {
      const first = results[0];
      return errorResponse(first?.status ?? 400, first?.error ?? "No stance was recorded.");
    }
    return NextResponse.json({ success: true, completed, results });
  } catch (error) {
    return handleRouteError(error);
  }
}
