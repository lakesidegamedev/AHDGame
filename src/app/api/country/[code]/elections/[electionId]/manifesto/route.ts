/**
 * POST /api/country/[code]/elections/[electionId]/manifesto
 * Saves or locks a manifesto authored by a party chair.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { pledgeCatalogFor } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import { upsertManifestoDraft, saveLockedManifesto } from "@/lib/db/collections/manifestos";
import { MANIFESTO_PLEDGE_COUNT, type Pledge } from "@/lib/db/types/manifesto";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { getGameTime } from "@/lib/time/gameTime";
import { isPrimaryEnded } from "@/lib/elections/phases";
import { manifestoCampaignId } from "@/lib/elections/manifestos/campaignId";
import {
  supportsManifestos,
  usesPublicCampaignManifestos,
} from "@/lib/elections/manifestos/campaigns";

const bodySchema = z.object({
  pledges: z.array(z.string().min(1)).max(MANIFESTO_PLEDGE_COUNT),
  action: z.enum(["save", "lock"]).optional().default("save"),
});

async function resolveContext(request: Request, code: string, electionId: string) {
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return { error: errorResponse(400, "Invalid country") };
  }
  if (!supportsManifestos(countryId)) {
    return { error: errorResponse(400, "Manifestos are not available in this country") };
  }
  if (!ObjectId.isValid(electionId)) {
    return { error: errorResponse(400, "Invalid electionId") };
  }
  const auth = await requireHumanSessionWithCharacter(request);
  if (!auth.ok) return { error: auth.response };

  const db = await getDb();
  const election = await electionsCollection(db).findOne({
    _id: new ObjectId(electionId),
    countryId,
  });
  if (!election) {
    return { error: errorResponse(404, "Election not found") };
  }
  const nationalCampaign = usesPublicCampaignManifestos(countryId);
  const campaignId = nationalCampaign ? manifestoCampaignId(countryId, election) : election._id;
  if (!campaignId)
    return { error: errorResponse(400, "This election does not use a party manifesto") };
  if (nationalCampaign) {
    const gameTime = await getGameTime();
    if (
      (election.status !== "active" && election.status !== "upcoming") ||
      isPrimaryEnded(election, gameTime.currentTurn, gameTime)
    ) {
      return { error: errorResponse(409, "Manifestos close when the primary ends") };
    }
  }
  // The caller's chaired party (leaders author manifestos).
  const party = await politicalPartiesCollection(db).findOne(
    { countryId, chairId: auth.user.character._id },
    { projection: { sequentialId: 1 } }
  );

  return {
    db,
    countryId,
    campaignId,
    party,
    characterId: auth.user.character._id,
    userId: auth.user.character.userId,
  };
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; electionId: string }> }
) {
  try {
    const { code, electionId } = await params;
    const ctx = await resolveContext(request, code, electionId);
    if ("error" in ctx) return ctx.error;

    const rl = checkRateLimit(
      `api/country/[code]/elections/[electionId]/manifesto:${String(ctx.userId)}`,
      20,
      60000
    );
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    if (!ctx.party) {
      return errorResponse(403, "Only a party leader can author a manifesto");
    }

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { pledges: pledgeIds, action } = parsed.data;

    const validIds = new Set(pledgeCatalogFor(ctx.countryId).map((e) => e.id));
    const pledges: Pledge[] = pledgeIds.map((id) => ({ catalogEntryId: id }));

    const input = {
      countryId: ctx.countryId,
      electionId: ctx.campaignId,
      party: String(ctx.party.sequentialId),
      pledges,
      authorCharacterId: ctx.characterId,
      isNPP: false,
      now: new Date(),
    };
    if (action === "lock") {
      const locked = await saveLockedManifesto(ctx.db, input, validIds);
      if (!locked.ok) return errorResponse(locked.conflict ? 409 : 400, locked.error);
    } else {
      for (const id of pledgeIds) {
        if (!validIds.has(id)) return errorResponse(400, `unknown pledge: ${id}`);
      }
      if (!(await upsertManifestoDraft(ctx.db, input))) {
        return errorResponse(409, "Manifesto is locked and cannot be edited");
      }
    }

    return NextResponse.json({ ok: true, locked: action === "lock" });
  } catch (err) {
    return handleRouteError(err);
  }
}
