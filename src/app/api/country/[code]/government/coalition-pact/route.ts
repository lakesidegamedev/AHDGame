// GET /api/country/[code]/government/coalition-pact — read active pact & cabinet quota compliance
// POST /api/country/[code]/government/coalition-pact — sign or withdraw from coalition pact
// Auth: requireAuth (GET), requireAuthWithCharacter (POST)
// Error codes: 400, 401, 403, 404
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { badRequest, errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requireAuth, requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getParliamentaryCountryId } from "@/lib/government/parliamentaryCountry";
import {
  acceptCoalitionPact,
  getCoalitionPactView,
  signCoalitionPact,
  withdrawCoalitionPact,
} from "@/lib/coalitions/commands/coalitionPact";

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = getParliamentaryCountryId(code);

    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    return NextResponse.json(await getCoalitionPactView(db, countryId));
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
    const { code } = await params;
    const countryId = getParliamentaryCountryId(code);

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/government/coalition-pact:${auth.user.userId}`,
      15,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, z.record(z.string(), z.unknown()));
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const body = parsed.data;

    const db = await getDb();
    if (body.action === "sign") {
      return NextResponse.json(
        await signCoalitionPact(db, countryId, auth.user.character, {
          partnerPartyIds: body.partnerPartyIds,
          kind: body.kind,
          promisedCabinetSeatsByParty: body.promisedCabinetSeatsByParty,
          redLineDomains: body.redLineDomains,
        })
      );
    }

    if (body.action === "accept") {
      return NextResponse.json(await acceptCoalitionPact(db, countryId, auth.user.character));
    }

    if (body.action === "withdraw") {
      return NextResponse.json(
        await withdrawCoalitionPact(db, countryId, auth.user.character, {
          reason: body.reason,
        })
      );
    }

    throw badRequest("Invalid action. Expected 'sign', 'accept', or 'withdraw'");
  } catch (error) {
    return handleRouteError(error);
  }
}
