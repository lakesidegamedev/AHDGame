import { NextResponse } from "next/server";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { z } from "zod";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import type { PoliticalParty } from "@/lib/db/types/party";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { canActAsChair } from "@/lib/parties/actingChair";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

const heroSchema = z.object({
  heroImageUrl: z
    .string()
    .url("Invalid hero image URL")
    .refine((url) => url.startsWith("http://") || url.startsWith("https://"), {
      message: "Hero image URL must use http or https",
    })
    .optional(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const parsed = await parseJsonBody(request, heroSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { heroImageUrl } = parsed.data;

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/hero:${authResult.user.userId}`,
      60,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const authData = authResult.user;

    const db = await getDb();

    const party = await findPartyBySequentialId(db, id, countryId);

    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const isAdmin = authData.isAdmin;

    if (!canActAsChair(party, authData.character._id) && !isAdmin) {
      return errorResponse(
        403,
        "Only the party chair (or acting vice-chair when the chair seat is vacant) can update the hero image"
      );
    }

    await politicalPartiesCollection(db).updateOne({ _id: party._id }, { $set: { heroImageUrl } });

    return NextResponse.json({ message: "Hero image updated successfully" });
  } catch (error) {
    return handleRouteError(error);
  }
}
