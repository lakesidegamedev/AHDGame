// POST /api/admin/commodities/[type]/peg — sets a persistent global hard peg.
// DELETE /api/admin/commodities/[type]/peg — removes the global hard peg.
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

const schema = z.object({ price: z.number().positive() });

export async function POST(request: Request, { params }: { params: Promise<{ type: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { type } = await params;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const result = await commodityPricesCollection(db).updateOne(
      { commodity: type } as Record<string, unknown>,
      {
        $set: {
          hardPeg: parsed.data.price,
          globalPrice: parsed.data.price,
          updatedAt: new Date(),
        },
      }
    );

    if (result.matchedCount === 0) return errorResponse(404, "Commodity not found");

    return NextResponse.json({ success: true, hardPeg: parsed.data.price });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ type: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { type } = await params;
    const db = await getDb();
    const result = await commodityPricesCollection(db).updateOne(
      { commodity: type } as Record<string, unknown>,
      {
        $unset: { hardPeg: "" },
        $set: { updatedAt: new Date() },
      }
    );

    if (result.matchedCount === 0) return errorResponse(404, "Commodity not found");

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
