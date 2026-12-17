// POST /api/admin/commodities/[type]/state-peg-country
// Sets state hard pegs for ALL states in a country.
// Body: { countryId: string, price: number }
// Auth: requireAdmin
// Errors: 403, 400, 404

import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { countryIdSchema } from "@/lib/api/schemas/country";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { State } from "@/lib/db/types/state";
import { statesCollection } from "@/lib/db/repositories/states";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";

const schema = z.object({
  countryId: countryIdSchema,
  price: z.number().positive(),
});

export async function POST(request: Request, { params }: { params: Promise<{ type: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { type } = await params;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { countryId, price } = parsed.data;
    const db = await getDb();

    const states = await statesCollection(db)
      .find({ countryId }, { projection: { _id: 1 } })
      .toArray();

    const stateIds = states.map((s) => String(s._id)).filter((id) => !NATIONAL_SCOPE_IDS.has(id));

    if (stateIds.length === 0) return errorResponse(404, "No states found for country");

    const setFields: Record<string, unknown> = { updatedAt: new Date() };
    for (const stateId of stateIds) {
      setFields[`stateHardPegs.${stateId}`] = price;
      setFields[`statePrices.${stateId}`] = price;
    }

    const result = await commodityPricesCollection(db).updateOne(
      { commodity: type } as Record<string, unknown>,
      { $set: setFields }
    );

    if (result.matchedCount === 0) return errorResponse(404, "Commodity not found");

    return NextResponse.json({ success: true, statesPegged: stateIds.length });
  } catch (error) {
    return handleRouteError(error);
  }
}
