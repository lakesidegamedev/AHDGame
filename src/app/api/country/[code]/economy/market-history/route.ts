import { NextResponse } from "next/server";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { buildCountryMarketHistory } from "@/lib/economy/queries/countryMarketHistory";
import { normalizeHistoryTurns } from "@/lib/economy/rules/macroHistory";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!Object.hasOwn(COUNTRY_CONFIGS, countryId))
      return errorResponse(400, "Invalid country code");
    const search = new URL(request.url).searchParams;
    const rawTurns = search.get("turns"),
      rawUntil = search.get("until");
    const turns = rawTurns === null ? undefined : Number(rawTurns);
    const until = rawUntil === null ? undefined : Number(rawUntil);
    const user = await getAuthUser();
    if (!user?.isAdmin && !(await getEnabledCountryIds()).includes(countryId)) {
      return NextResponse.json(
        { countryId, exchange: null, turns: normalizeHistoryTurns(turns), points: [] },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }
    const data = await buildCountryMarketHistory(await getDb(), countryId, turns, until);
    return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
