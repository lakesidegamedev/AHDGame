import { errorResponse } from "@/lib/api/errors";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getGameState } from "@/lib/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { setNationalAgenda } from "@/lib/parties/commands/setNationalAgenda";
import { containsDiscordInvite } from "@/lib/parties/rules/agendaText";
import { getCurrentAgenda } from "@/lib/parties/queries/currentAgenda";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

const NO_INVITES = "Discord invite links are not allowed in a party agenda";

const agendaSchema = z.object({
  headline: z
    .string()
    .min(1)
    .max(120)
    .refine((v) => !containsDiscordInvite(v), NO_INVITES),
  detail: z
    .string()
    .max(500)
    .refine((v) => !containsDiscordInvite(v), NO_INVITES)
    .optional()
    .default(""),
});

// GET /api/country/[code]/parties/[id]/agenda — return the active agenda for this party.
// Auth: any authenticated user can read (the banner is shown to everyone).
export async function GET(_request: Request, { params }: RouteParams) {
  const { code, id: partyId } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return errorResponse(400, "Invalid country code");
  }

  const db = await getDb();
  const party = await findPartyBySequentialId(db, partyId, countryId);
  if (!party) return errorResponse(404, "Party not found");

  const gameState = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    iteration?: { type: string; number: number };
  }>(db).findOne({ _id: "current" }, { projection: { _id: 1, currentTurn: 1, iteration: 1 } });
  const currentTurn = gameState?.currentTurn ?? 0;
  const iterationId = gameState?.iteration
    ? `${gameState.iteration.type}-${gameState.iteration.number}`
    : "default";

  const agenda = await getCurrentAgenda(
    db,
    countryId,
    String(party.sequentialId),
    iterationId,
    currentTurn
  );
  return NextResponse.json({ agenda });
}

// POST /api/country/[code]/parties/[id]/agenda — chair-only set the National Agenda.
// Auth: requireAuthWithCharacter; chair / vice-chair / admin only.
// Errors: 400, 401, 403, 404
export async function POST(request: Request, { params }: RouteParams) {
  const { code, id: partyId } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return errorResponse(400, "Invalid country code");
  }

  const authResult = await requireAuthWithCharacter();
  if (!authResult.ok) return authResult.response;
  const authUser = authResult.user;

  const parsed = await parseJsonBody(request, agendaSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }

  const db = await getDb();
  const party = await findPartyBySequentialId(db, partyId, countryId);
  if (!party) return errorResponse(404, "Party not found");

  const isAdmin = authUser.isAdmin;
  const isChair = party.chairId?.equals(authUser.character._id);
  const isViceChair = party.viceChairId?.equals(authUser.character._id);
  if (!isAdmin && !isChair && !isViceChair) {
    return errorResponse(403, "Only the party chair, vice chair, or an admin can set the agenda");
  }

  const gameState = await getGameState(db);
  const currentTurn = gameState?.currentTurn ?? 0;
  const iterationId = gameState?.iteration
    ? `${gameState.iteration.type}-${gameState.iteration.number}`
    : "default";

  const result = await setNationalAgenda(
    {
      countryId,
      partyId: String(party.sequentialId),
      iterationId,
      headline: parsed.data.headline,
      detail: parsed.data.detail ?? "",
      setBy: authUser.character._id,
      setAtTurn: currentTurn,
    },
    db
  );
  if (!result.ok) {
    return errorResponse(400, result.reason);
  }

  return NextResponse.json({ ok: true, agendaId: result.agendaId.toString() });
}
