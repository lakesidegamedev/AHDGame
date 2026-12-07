// POST /api/admin/commodities/[type]/state-nudge
// Sets a one-shot state price nudge. Drift resumes from nudged value next turn.
// Body: { stateId: string, price: number }
// Auth: requireAdmin
// Errors: 403, 400, 404

import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";

const schema = z.object({
  stateId: z.string().min(1),
  price: z.number().positive(),
});

export async function POST(request: Request, { params }: { params: Promise<{ type: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { type } = await params;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { stateId, price } = parsed.data;
    const db = await getDb();
    const result = await commodityPricesCollection(db).updateOne(
      { commodity: type } as Record<string, unknown>,
      {
        $set: {
          [`stateNudges.${stateId}`]: price,
          updatedAt: new Date(),
        },
      }
    );

    if (result.matchedCount === 0) return errorResponse(404, "Commodity not found");

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
