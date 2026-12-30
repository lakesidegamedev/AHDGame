import { z } from "zod";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { errorResponse, handleRouteError, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { negotiateExit, respondSovereigntyCrisis } from "@/lib/referendum/negotiateExit";
import {
  isNationalCrisisChoice,
  isRegionalCrisisChoice,
} from "@/lib/referendum/rules/sovereigntyCrisis";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import { ObjectId } from "mongodb";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { sovereigntyMemberRegionIds } from "@/lib/referendum/rules/sovereigntyRegions";

type Context = { params: Promise<{ code: string; refId: string }> };

const termsSchema = z.object({
  debtSharePct: z.number().min(0).max(200),
  treasuryAssetSplitPct: z.number().min(0).max(150),
  currencyTransition: z.enum(["keep_union_peg", "shared_currency_2yr"]),
  militaryBaseLease: z.enum(["evacuate", "lease_5yr", "joint_command"]),
  tradeRegime: z.enum(["customs_union", "fta", "standard_border"]),
  transitionTurns: z.union([z.literal(12), z.literal(24), z.literal(48)]),
});

const sideSchema = z.enum(["regional", "national"]).optional();

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("propose"),
    side: sideSchema,
    expectedRevision: z.number().int().min(0).optional(),
    terms: termsSchema,
  }),
  z.object({
    action: z.literal("counter"),
    side: sideSchema,
    expectedRevision: z.number().int().min(0).optional(),
    terms: termsSchema,
  }),
  z.object({
    action: z.literal("accept"),
    side: sideSchema,
    expectedRevision: z.number().int().min(0).optional(),
  }),
  z.object({
    action: z.literal("withdraw"),
    side: sideSchema,
    expectedRevision: z.number().int().min(0).optional(),
  }),
  z.object({
    action: z.literal("crisis_response"),
    side: sideSchema,
    choice: z.string().min(1).max(64),
  }),
]);

export async function POST(request: Request, { params }: Context) {
  try {
    const { code, refId: id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country.");
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid referendum ID.");
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const ref = await getReferendumCollection(db).findOne({
      _id: new ObjectId(id),
      countryId,
    });
    if (!ref) return errorResponse(404, "Referendum not found.");

    const isNational = await isSittingLeader(db, countryId, auth.user.character._id);
    const members = sovereigntyMemberRegionIds(ref.regionId);
    const regionalRow = await governorOfficeStateCollection(db).findOne({
      countryId,
      stateId: { $in: members },
      characterId: auth.user.character._id,
    });
    const isRegional = regionalRow != null;
    if (!isNational && !isRegional && !auth.user.isAdmin) {
      return errorResponse(
        403,
        "Only the sitting head of government or regional executive can negotiate this exit."
      );
    }
    // Someone who holds both offices says which one they are speaking for.
    const asked = parsed.data.side;
    const canSpeakFor = {
      national: isNational || auth.user.isAdmin === true,
      regional: isRegional || auth.user.isAdmin === true,
    };
    if (asked && !canSpeakFor[asked]) {
      return errorResponse(403, "You do not hold that side's office.");
    }
    const side = asked ?? (isNational ? "national" : "regional");

    if (parsed.data.action === "crisis_response") {
      const choice = parsed.data.choice;
      const valid =
        side === "national" ? isNationalCrisisChoice(choice) : isRegionalCrisisChoice(choice);
      if (!valid) return errorResponse(400, "Invalid crisis response for your office.");
      const out = await respondSovereigntyCrisis(db, {
        referendumId: id,
        side,
        choice: choice as never,
        actorCharacterId: String(auth.user.character._id),
      });
      return statusResponse(out.status, out.body);
    }

    const out = await negotiateExit(db, {
      referendumId: id,
      side,
      action: parsed.data.action,
      expectedRevision: parsed.data.expectedRevision,
      terms: "terms" in parsed.data ? parsed.data.terms : undefined,
    });
    return statusResponse(out.status, out.body);
  } catch (error) {
    return handleRouteError(error);
  }
}
