import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  DIPLOMATIC_THREAD_INTENTS,
  ULTIMATUM_CONSEQUENCES,
  type DiplomaticThreadDoc,
} from "@/lib/db/types/diplomacy";
import { diplomaticThreadsCollection } from "@/lib/db/repositories/diplomaticThreads";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { sendDiplomaticThread } from "@/lib/diplomacy/commands/diplomaticThreads";

export const dynamic = "force-dynamic";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const postSchema = z.object({
  fromCountry: countrySchema.optional(),
  toCountry: countrySchema,
  intent: z.enum(DIPLOMATIC_THREAD_INTENTS),
  subject: z.string().trim().min(2).max(140),
  body: z.string().trim().min(2).max(1200),
  deadlineTurns: z.number().int().min(6).max(96).optional(),
  ultimatumConsequence: z
    .object({
      kind: z.enum(ULTIMATUM_CONSEQUENCES),
      commodity: z.string().trim().min(1).max(64).optional(),
      durationTurns: z.number().int().min(6).max(120).optional(),
    })
    .optional(),
  conflictId: z.string().trim().min(1).optional(),
  organizationId: z.string().trim().min(1).optional(),
});

export async function GET(request: Request) {
  try {
    const db = await getDb();
    const url = new URL(request.url);
    const country = url.searchParams.get("country")?.trim().toUpperCase();
    const filter =
      country && country in COUNTRY_CONFIGS
        ? { $or: [{ fromCountry: country as CountryId }, { toCountry: country as CountryId }] }
        : {};
    const rows = await diplomaticThreadsCollection<DiplomaticThreadDoc>(db)
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(80)
      .toArray();
    return NextResponse.json({ threads: rows });
  } catch (err) {
    return handleRouteError(err, { route: "GET /api/world/diplomacy/threads" });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, postSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const fromCountry = parsed.data.fromCountry ?? (auth.user.character.countryId as CountryId);
    const isAdmin = auth.user.isAdmin === true;
    const perm = await requirePeaceNegotiator(db, fromCountry, auth.user.character._id, isAdmin);
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const currentTurn = gs?.currentTurn ?? 0;

    const res = await sendDiplomaticThread(db, {
      fromCountry,
      toCountry: parsed.data.toCountry,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      intent: parsed.data.intent,
      subject: parsed.data.subject,
      body: parsed.data.body,
      currentTurn,
      deadlineTurns: parsed.data.deadlineTurns,
      ultimatumConsequence: parsed.data.ultimatumConsequence ?? null,
      conflictId: parsed.data.conflictId,
      organizationId: parsed.data.organizationId,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json({ ok: true, thread: res.thread }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/threads" });
  }
}
