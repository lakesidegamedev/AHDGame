import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { respondDiplomaticThread } from "@/lib/diplomacy/commands/diplomaticThreads";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const bodySchema = z.object({
  responderCountry: countrySchema.optional(),
  action: z.enum(["reply", "accept", "reject", "withdraw"]),
  body: z.string().trim().min(1).max(1200),
});

export async function POST(request: Request, context: { params: Promise<{ threadId: string }> }) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { threadId } = await context.params;
    const db = await getDb();
    const responderCountry =
      parsed.data.responderCountry ?? (auth.user.character.countryId as CountryId);
    const perm = await requirePeaceNegotiator(
      db,
      responderCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const res = await respondDiplomaticThread(db, {
      threadId,
      responderCountry,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      action: parsed.data.action,
      body: parsed.data.body,
      currentTurn: gs?.currentTurn ?? 0,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json({ ok: true, status: res.status, note: res.note });
  } catch (err) {
    return handleRouteError(err, {
      route: "POST /api/world/diplomacy/threads/[threadId]/respond",
    });
  }
}
