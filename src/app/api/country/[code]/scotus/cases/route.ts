// GET /api/country/[code]/scotus/cases - Pending and decided Docket cases.
// Auth: requireBasicAuth
// Errors: 400, 401, 404
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import {
  readJapanSupremeCourt,
  writeJapanSupremeCourt,
} from "@/lib/countries/jp/supremeCourt/http";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import {
  requireAuth,
  requireBasicAuth,
  requireHumanSessionWithCharacter,
} from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getScotusCaseHistory, getScotusUpcomingCases } from "@/lib/scotus/queries";
import { getScotusPresetSeed } from "@/lib/scotus/presetData";
import { getGameStateCore } from "@/lib/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import { getAntitrustCourtView } from "@/lib/countries/us/antitrustCourt/view";
import {
  fileAntitrustCourtCase,
  voteOnAntitrustCourtCase,
} from "@/lib/countries/us/antitrustCourt/commands";

interface RouteContext {
  params: Promise<{ code: string }>;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const { code } = await context.params;
    if (countryHasFeature("japanSupremeCourt", code.toUpperCase())) return readJapanSupremeCourt();
    const view = new URL(request.url).searchParams.get("view");
    if (view === "antitrust") {
      if (!countryHasFeature("supremeCourtDocket", code.toUpperCase())) {
        return errorResponse(404, "Court docket not found.");
      }
      const auth = await requireAuth();
      if (!auth.ok) return auth.response;
      const state = await getGameStateCore();
      return NextResponse.json(
        await getAntitrustCourtView(
          await getDb(),
          auth.user.character?._id,
          state?.currentTurn ?? 0
        ),
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(404, "Country not found");
    }
    if (!countryHasFeature("supremeCourtDocket", countryId)) {
      return NextResponse.json({ cases: [], upcomingCases: [] });
    }

    const preset = new URL(request.url).searchParams.get("preset") ?? undefined;
    const db = await getDb();
    const [cases, upcomingCases, gameState] = await Promise.all([
      getScotusCaseHistory(db, countryId, preset),
      getScotusUpcomingCases(db, countryId, preset),
      getGameStateCore(db),
    ]);
    const seed = getScotusPresetSeed(preset ?? gameState?.preset ?? "");
    return NextResponse.json({ cases, upcomingCases, proceduralOnly: seed?.docket.length === 0 });
  } catch (error) {
    return handleRouteError(error);
  }
}

const courtId = z.string().refine(isHexObjectIdString);
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("file"), respondentId: courtId, targetId: courtId }),
  z.object({ action: z.literal("vote"), caseId: courtId, vote: z.enum(["order", "dismiss"]) }),
]);

export async function POST(request: Request, context: RouteContext) {
  try {
    const { code } = await context.params;
    if (countryHasFeature("japanSupremeCourt", code.toUpperCase()))
      return writeJapanSupremeCourt(request);
    if (!countryHasFeature("supremeCourtDocket", code.toUpperCase())) {
      return errorResponse(404, "Court docket not found.");
    }
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;
    const limited = checkRateLimit(`scotus-antitrust:${auth.user.userId}`, 20, 60_000);
    if (!limited.ok) return rateLimitResponse(limited.retryAfter);
    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const data = parsed.data;
    const characterId = auth.user.character._id;
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const state = await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      );
      if (!state) return errorResponse(409, "The game is not ready.");
      const result =
        data.action === "file"
          ? await fileAntitrustCourtCase(db, {
              characterId,
              respondentId: new ObjectId(data.respondentId),
              targetId: new ObjectId(data.targetId),
              turn: state.currentTurn,
            })
          : await voteOnAntitrustCourtCase(db, {
              characterId,
              caseId: new ObjectId(data.caseId),
              vote: data.vote,
              turn: state.currentTurn,
            });
      return result.ok
        ? NextResponse.json({ success: true })
        : errorResponse(result.status, result.error);
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
