import { NextResponse } from "next/server";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requireTradeMinister } from "@/lib/api/requireTradeMinister";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { ZOD_COUNTRY_ENUM, type CountryId } from "@/lib/constants/countries";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { TRADE_MINISTER_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import { TRADE_EMBARGO_MAX_DURATION_TURNS } from "@/lib/trade/constants";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { spendMinisterialAction } from "@/lib/cabinet/ministerialActionPool";
import { setForeignOperationPolicy } from "./commands";

const policySchema = z.object({
  hostCountryId: z.enum(ZOD_COUNTRY_ENUM),
  corporationId: z.string().refine((value) => ObjectId.isValid(value)),
  sectorType: z.enum(OPERATING_SECTOR_TYPES),
  enabled: z.boolean(),
  durationTurns: z.number().int().min(1).max(TRADE_EMBARGO_MAX_DURATION_TURNS).optional(),
});

/** Prepared command: the route and UI must expose only the approved duration policy. */
export async function setForeignOperationPolicyByMinister(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit(`foreign-operations:${auth.user.character._id}`, 10, 60_000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);
    const parsed = await parseJsonBody(request, policySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const input = parsed.data;
    const country = input.hostCountryId as CountryId;
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const minister = await requireTradeMinister(
        country,
        auth.user.character._id,
        auth.user.character.name,
        db,
        auth.user.isAdmin === true
      );
      if (!minister.ok) return minister.response;
      const result = await setForeignOperationPolicy(db, {
        hostCountryId: country,
        corporationId: new ObjectId(input.corporationId),
        sectorType: input.sectorType,
        actorId: auth.user.character._id,
        enabled: input.enabled,
        durationTurns: input.durationTurns,
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      const seat = TRADE_MINISTER_POSITION_BY_COUNTRY[country];
      if (result.changed && input.enabled && seat && minister.auth.positionId === seat) {
        const members = getCabinetMembersCollection(db);
        const member = await members.findOne({
          countryId: country,
          positionId: seat,
          characterId: auth.user.character._id,
        });
        if (!member) return errorResponse(409, "The trade minister changed. Try again.");
        const witness = await members.updateOne(
          { _id: member._id, characterId: auth.user.character._id },
          { $set: { updatedAt: new Date() } }
        );
        if (witness.matchedCount !== 1)
          return errorResponse(409, "The trade minister changed. Try again.");
        const spend = await spendMinisterialAction(db, country, member);
        if (!spend.ok)
          return errorResponse(400, "No cabinet actions remaining to impose a restriction.");
      }
      return NextResponse.json({ success: true, changed: result.changed });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
