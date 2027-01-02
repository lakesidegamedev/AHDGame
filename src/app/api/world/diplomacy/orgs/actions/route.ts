import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  isVotedOrgAction,
  ORG_ACTION_KINDS,
  ORG_VOTED_ACTION_KINDS,
} from "@/lib/db/types/orgEnhancements";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  enactOrgEnforcementAction,
  tableOrgVotedAction,
} from "@/lib/internationalOrganizations/commands/orgEnhancements";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const bodySchema = z.object({
  organizationId: z.string().trim().min(1).max(64),
  kind: z.enum([...ORG_ACTION_KINDS, ...ORG_VOTED_ACTION_KINDS]),
  proposedByCountry: countrySchema.optional(),
  targetCountryId: countrySchema.optional(),
  conflictId: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(3).max(140),
  rationale: z.string().trim().min(3).max(600),
  durationTurns: z.number().int().min(6).max(240).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const proposedByCountry =
      parsed.data.proposedByCountry ?? (auth.user.character.countryId as CountryId);
    const perm = await requirePeaceNegotiator(
      db,
      proposedByCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const kind = parsed.data.kind;
    if (isVotedOrgAction(kind)) {
      return await withAtomicEconomicCommand(db, async (db) => {
        const tabled = await tableOrgVotedAction(db, {
          organizationId: parsed.data.organizationId,
          kind,
          proposedByCountry,
          targetCountryId: parsed.data.targetCountryId,
          title: parsed.data.title,
          rationale: parsed.data.rationale,
          actorId: auth.user.character._id.toString(),
          actorName: auth.user.character.name,
          currentTurn: gs?.currentTurn ?? 0,
        });
        if (!tabled.ok) return errorResponse(400, tabled.error);
        return NextResponse.json(
          { ok: true, legislationId: tabled.legislationId },
          { status: 201 }
        );
      });
    }
    const res = await enactOrgEnforcementAction(db, {
      organizationId: parsed.data.organizationId,
      kind,
      proposedByCountry,
      targetCountryId: parsed.data.targetCountryId,
      conflictId: parsed.data.conflictId,
      title: parsed.data.title,
      rationale: parsed.data.rationale,
      durationTurns: parsed.data.durationTurns,
      actorId: auth.user.character._id.toString(),
      actorName: auth.user.character.name,
      currentTurn: gs?.currentTurn ?? 0,
    });
    if (!res.ok) return errorResponse(400, res.error);
    return NextResponse.json({ ok: true, action: res.action }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/orgs/actions" });
  }
}
