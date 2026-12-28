import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { proposeMediationSummit, respondToMediation } from "@/lib/diplomacy/commands/mediation";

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
  demilitarises: countrySchema.optional(),
  summary: z.string().trim().min(4).max(600),
});

/** One of the two governments leading the war answers a package. */
const respondSchema = z.object({
  mediationId: z.string().trim().min(1),
  action: z.enum(["accept", "reject"]),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, z.union([respondSchema, bodySchema]));
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const body = parsed.data;
    const homeCountry = auth.user.character.countryId as CountryId;
    const mediatorCountry =
      "mediationId" in body ? homeCountry : (body.mediatorCountry ?? homeCountry);
    const perm = await requirePeaceNegotiator(
      db,
      mediatorCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const currentTurn = await getCurrentTurn(db);
    if ("mediationId" in body) {
      const answered = await respondToMediation(db, {
        mediationId: body.mediationId,
        countryId: homeCountry,
        action: body.action,
        currentTurn,
      });
      if (!answered.ok) return errorResponse(409, answered.error);
      return NextResponse.json(answered);
    }
    const res = await proposeMediationSummit(db, {
      conflictId: body.conflictId,
      mediatorCountry,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      clauses: body.clauses as PeaceTerm[],
      demilitarises: body.demilitarises,
      summary: body.summary,
      currentTurn,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/mediation" });
  }
}
