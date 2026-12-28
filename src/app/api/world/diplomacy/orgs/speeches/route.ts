import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { recordOrgVoteSpeech } from "@/lib/internationalOrganizations/commands/orgEnhancements";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const bodySchema = z.object({
  organizationId: z.string().trim().min(1).max(64),
  ballotId: z.string().trim().min(1).max(64),
  countryId: countrySchema.optional(),
  stance: z.enum(["yes", "no", "abstain", "veto"]),
  speech: z.string().trim().min(2).max(600),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const countryId = parsed.data.countryId ?? (auth.user.character.countryId as CountryId);
    const perm = await requirePeaceNegotiator(
      db,
      countryId,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const res = await recordOrgVoteSpeech(db, {
      organizationId: parsed.data.organizationId,
      ballotId: parsed.data.ballotId,
      countryId,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      stance: parsed.data.stance,
      speech: parsed.data.speech,
      currentTurn: gs?.currentTurn ?? 0,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json({ ok: true, record: res.record }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/orgs/speeches" });
  }
}
