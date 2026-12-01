import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { foreignOperationsRestrictionsCollection } from "@/lib/db/repositories/foreignOperationsRestrictions";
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
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { spendMinisterialAction } from "@/lib/cabinet/ministerialActionPool";
import { setForeignOperationPolicy } from "./commands";

const policySchema = z
  .object({
    hostCountryId: z.enum(ZOD_COUNTRY_ENUM),
    corporationId: z.string().refine((value) => ObjectId.isValid(value)),
    sectorType: z.enum(OPERATING_SECTOR_TYPES),
    enabled: z.boolean(),
  })
  .strict();

/** Prepared command for standing restrictions, held until all entry paths are covered. */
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

/** Read standing restrictions for one host; no policy changes occur on reads. */
export async function listForeignOperationPolicies(request: Request) {
  try {
    const parsed = z
      .enum(ZOD_COUNTRY_ENUM)
      .safeParse(new URL(request.url).searchParams.get("country"));
    if (!parsed.success) return errorResponse(400, "Invalid country.");
    const db = await getDb();
    const country = parsed.data;
    const turn = await getCurrentTurn(db);
    const prefix = `${country}:`;
    const rows = await foreignOperationsRestrictionsCollection(db)
      .find({
        _id: { $gte: prefix, $lt: `${prefix}\uffff` },
        hostCountryId: country,
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gt: turn } }],
      })
      .toArray();
    const companies = rows.length
      ? await corporationsCollection(db)
          .find(
            { _id: { $in: rows.map((row) => row.corporationId) } },
            { projection: { name: 1, tickerSymbol: 1, countryId: 1 } }
          )
          .toArray()
      : [];
    const names = new Map(companies.map((company) => [company._id.toString(), company]));
    return NextResponse.json(
      {
        results: rows.map((row) => {
          const company = names.get(row.corporationId.toString());
          return {
            corporationId: row.corporationId.toString(),
            name: company?.name ?? "Unavailable company",
            ticker: company?.tickerSymbol ?? null,
            sectorType: row.sectorType,
          };
        }),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
