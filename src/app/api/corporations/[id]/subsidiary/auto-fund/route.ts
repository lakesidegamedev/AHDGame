import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { setParentAutoFund } from "@/lib/corporations/subsidiaries/commands/setParentAutoFund";

const bodySchema = z
  .object({
    enabled: z.boolean(),
    mode: z.enum(["fixed", "profitShare"]),
    fixedAmount: z.number().int().min(1).optional(),
    profitSharePct: z.number().min(0).max(100).optional(),
    keepOutOfDebt: z.boolean().optional(),
  })
  .refine((body) => !body.enabled || body.mode !== "fixed" || body.fixedAmount != null, {
    message: "A per-turn amount is required for fixed automatic funding.",
  })
  .refine((body) => !body.enabled || body.mode !== "profitShare" || body.profitSharePct != null, {
    message: "A profit share percentage is required for profit-share funding.",
  });

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/subsidiary/auto-fund
 * Parent CEO sets the subsidiary's automatic funding rule (suggestion 525):
 * a fixed per-turn amount or a share of the parent's profit, with an
 * optional keep-out-of-debt top-up. Auth: derived parent control.
 * Feature-gated.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`subsidiary-auto-fund:${auth.user.userId}`, 10, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { id } = await params;
    const subResolved = await resolveCorporation(db, id);
    if (!subResolved.ok) return subResolved.response;

    const result = await setParentAutoFund(db, {
      sub: subResolved.corporation,
      callerUserId: new ObjectId(auth.user.userId),
      callerCharacterId: auth.user.activeCharacterId,
      enabled: parsed.data.enabled,
      mode: parsed.data.mode,
      ...(parsed.data.fixedAmount != null ? { fixedAmount: parsed.data.fixedAmount } : {}),
      ...(parsed.data.profitSharePct != null ? { profitSharePct: parsed.data.profitSharePct } : {}),
      ...(parsed.data.keepOutOfDebt != null ? { keepOutOfDebt: parsed.data.keepOutOfDebt } : {}),
      now: new Date(),
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({ success: true, parentAutoFund: result.parentAutoFund });
  } catch (error) {
    return handleRouteError(error);
  }
}
