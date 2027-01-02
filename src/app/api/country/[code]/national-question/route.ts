// POST /api/country/[code]/national-question: answer the country's open event or national crisis
// Auth: requireHumanSession (bot tokens rejected); must be the sitting head of government
// Errors: 400, 401, 403, 404, 409, 429
import { NextResponse } from "next/server";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { requireHumanSession } from "@/lib/api/requireAuth";
import { nationalQuestionDecisionSchema } from "@/lib/api/schemas/nationalQuestion";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { resolveCountryIdentity } from "@/lib/country/countryIdentity";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { getDb } from "@/lib/mongodb";
import {
  decideNationalQuestion,
  type DecisionRefusal,
} from "@/lib/nationalQuestion/nationalQuestion";
import { SETTLE_APPROVAL } from "@/lib/nationalQuestion/rules/decisions";

const REFUSALS: Record<DecisionRefusal, string> = {
  nothing_to_decide: "This has already been decided.",
  low_approval: `The government needs ${SETTLE_APPROVAL}% approval to make this permanent.`,
  changed: "The country's position just changed. Look again and choose.",
};

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireHumanSession(request);
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(
      `api/country/national-question:${auth.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const countryId = (await params).code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country code");
    const parsed = await parseJsonBody(request, nationalQuestionDecisionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const turnBusy = await rejectDuringTurn(db);
    if (turnBusy) return turnBusy;
    const character = await getCharacterByUserId(db, auth.user.userId);
    if (!character) return errorResponse(404, "Character not found");
    if (!(await isSittingLeader(db, countryId, character._id)))
      return errorResponse(403, "Only the head of government can decide this.");

    const { name } = await resolveCountryIdentity(db, countryId, await getGameStatePreset(db));
    const refusal = await decideNationalQuestion(db, countryId, name, parsed.data);
    if (refusal) return errorResponse(409, REFUSALS[refusal]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
