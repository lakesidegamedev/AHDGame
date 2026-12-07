/**
 * POST /api/country/[code]/elections/[electionId]/manifesto
 * body { pledges: string[], action?: "save" | "lock" }
 * Saves or locks the party leader's manifesto. Chair only, UK only. Vote-share
 * effect gated by UK_MANIFESTO_VOTE_EFFECT. Write-only: reads come from
 * …/elections/manifestos, which serves the whole page at once; per-race GETs
 * were a traffic sink.
 */
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { Election } from "@/lib/db/types/election";
import { pledgeCatalogFor } from "@/lib/countries/uk/manifesto/pledgeCatalog";
import {
  upsertManifestoDraft,
  lockManifesto,
  validateManifestoPledges,
} from "@/lib/db/collections/manifestos";
import { MANIFESTO_PLEDGE_COUNT, type Pledge } from "@/lib/db/types/manifesto";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";

const bodySchema = z.object({
  pledges: z.array(z.string().min(1)).max(MANIFESTO_PLEDGE_COUNT),
  action: z.enum(["save", "lock"]).optional().default("save"),
});

async function resolveContext(request: Request, code: string, electionId: string) {
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return { error: errorResponse(400, "Invalid country") };
  }
  if (!countryHasFeature("ukDevolutionAndConference", countryId)) {
    return { error: errorResponse(400, "Manifestos are UK-only") };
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
  // The caller's chaired party (leaders author manifestos).
  const party = await politicalPartiesCollection(db).findOne({
    countryId,
    chairId: auth.user.character._id,
  });

  return {
    db,
    countryId,
    election,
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

    // For a save we allow a partial draft only up to the count; a lock requires
    // exactly the full, valid set (validated inside lockManifesto too).
    if (action === "lock") {
      const v = validateManifestoPledges(pledges, validIds);
      if (!v.ok) return errorResponse(400, v.error);
    } else {
      for (const id of pledgeIds) {
        if (!validIds.has(id)) {
          return errorResponse(400, `unknown pledge: ${id}`);
        }
      }
    }

    const partyKey = String(ctx.party.sequentialId);
    const now = new Date();
    const wrote = await upsertManifestoDraft(ctx.db, {
      countryId: ctx.countryId,
      electionId: ctx.election._id,
      party: partyKey,
      pledges,
      authorCharacterId: ctx.characterId,
      isNPP: false,
      now,
    });
    if (!wrote) {
      return errorResponse(409, "Manifesto is locked and cannot be edited");
    }

    if (action === "lock") {
      const locked = await lockManifesto(ctx.db, {
        countryId: ctx.countryId,
        electionId: ctx.election._id,
        party: partyKey,
        validCatalogIds: validIds,
        now,
      });
      if (!locked.ok) return errorResponse(400, locked.error);
    }

    return NextResponse.json({ ok: true, locked: action === "lock" });
  } catch (err) {
    return handleRouteError(err);
  }
}
