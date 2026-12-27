import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { proposeMediationSummit } from "@/lib/diplomacy/commands/mediation";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const clauseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("white_peace") }),
  z.object({
    kind: z.literal("indemnity"),
    payer: countrySchema,
    amount: z.number().finite().positive(),
  }),
  z.object({ kind: z.literal("demilitarisation"), turns: z.number().int().min(1).max(480) }),
]);

const bodySchema = z.object({
  mediatorCountry: countrySchema.optional(),
  conflictId: z.string().trim().min(1),
  clauses: z.array(clauseSchema).min(1).max(4),
  summary: z.string().trim().min(4).max(600),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const mediatorCountry =
      parsed.data.mediatorCountry ?? (auth.user.character.countryId as CountryId);
    const perm = await requirePeaceNegotiator(
      db,
      mediatorCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const res = await proposeMediationSummit(db, {
      conflictId: parsed.data.conflictId,
      mediatorCountry,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      clauses: parsed.data.clauses as PeaceTerm[],
      summary: parsed.data.summary,
      currentTurn: gs?.currentTurn ?? 0,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json({ ok: true, mediation: res.mediation }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/mediation" });
  }
}
