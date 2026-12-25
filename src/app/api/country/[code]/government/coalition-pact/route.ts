// GET /api/country/[code]/government/coalition-pact — read active pact & cabinet quota compliance
// POST /api/country/[code]/government/coalition-pact — sign or withdraw from coalition pact
// Auth: requireAuth (GET), requireAuthWithCharacter (POST)
// Error codes: 400, 401, 403, 404
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { badRequest, handleRouteError } from "@/lib/api/errors";
import { requireAuth, requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { getParliamentaryCountryId } from "@/lib/government/parliamentaryCountry";
import {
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
    const { code } = await params;
    const countryId = getParliamentaryCountryId(code);

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      throw badRequest("Request body must be a JSON object");
    }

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

    if (body.action === "withdraw") {
      return NextResponse.json(
        await withdrawCoalitionPact(db, countryId, auth.user.character, {
          reason: body.reason,
        })
      );
    }

    throw badRequest("Invalid action. Expected 'sign' or 'withdraw'");
  } catch (error) {
    return handleRouteError(error);
  }
}
