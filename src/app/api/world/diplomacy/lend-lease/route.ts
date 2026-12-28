import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { executeLendLeaseTransfer } from "@/lib/diplomacy/commands/lendLease";
import { LEND_LEASE_PURPOSES } from "@/lib/diplomacy/rules/lendLease";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const bodySchema = z.object({
  fromCountry: countrySchema.optional(),
  toCountry: countrySchema,
  amountAnchor: z.number().finite().positive(),
  purpose: z.enum(LEND_LEASE_PURPOSES),
  note: z.string().trim().min(1).max(400),
  conflictId: z.string().trim().min(1).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const fromCountry = parsed.data.fromCountry ?? (auth.user.character.countryId as CountryId);
    const perm = await requirePeaceNegotiator(
      db,
      fromCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const res = await executeLendLeaseTransfer(db, {
      fromCountry,
      toCountry: parsed.data.toCountry,
      amountAnchor: parsed.data.amountAnchor,
      purpose: parsed.data.purpose,
      note: parsed.data.note,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      currentTurn: gs?.currentTurn ?? 0,
      conflictId: parsed.data.conflictId,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json({ ok: true, transfer: res.transfer }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/lend-lease" });
  }
}
