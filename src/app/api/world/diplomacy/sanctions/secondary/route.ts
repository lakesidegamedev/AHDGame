import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePeaceNegotiator } from "@/lib/api/requirePeaceNegotiator";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { imposeEmbargo } from "@/lib/trade/commands/embargoCommands";
import { TRADE_EMBARGO_MAX_DURATION_TURNS } from "@/lib/trade/constants";
import { logWireEvent } from "@/lib/wireEvent";

const countrySchema = z
  .string()
  .trim()
  .min(2)
  .max(3)
  .transform((v) => v.toUpperCase())
  .refine((v): v is CountryId => v in COUNTRY_CONFIGS, "Invalid country code");

const bodySchema = z.object({
  sourceCountry: countrySchema.optional(),
  targetCountry: countrySchema,
  commodity: z.string().trim().min(1).max(64).default("all"),
  durationTurns: z.number().int().min(1).max(TRADE_EMBARGO_MAX_DURATION_TURNS).default(24),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { commodity, targetCountry, durationTurns } = parsed.data;
    if (
      commodity !== "all" &&
      !Object.prototype.hasOwnProperty.call(COMMODITY_BASE_PRICES, commodity)
    ) {
      return errorResponse(400, "Invalid commodity.");
    }

    const db = await getDb();
    const sourceCountry = parsed.data.sourceCountry ?? (auth.user.character.countryId as CountryId);
    const perm = await requirePeaceNegotiator(
      db,
      sourceCountry,
      auth.user.character._id,
      auth.user.isAdmin === true
    );
    if (!perm.ok) return perm.response;

    const gs = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1 } }
    );
    const res = await imposeEmbargo(db, {
      sourceCountry,
      targetCountry,
      commodity: commodity as CommodityType | "all",
      direction: "both",
      mode: "block",
      durationTurns,
      currentTurn: gs?.currentTurn ?? 0,
      createdBy: auth.user.character._id,
    });
    if (!res.ok) return errorResponse(400, res.error);

    await logWireEvent(
      "country_brief",
      `${COUNTRY_CONFIGS[sourceCountry]?.name ?? sourceCountry} imposed secondary sanctions (${commodity}) on ${COUNTRY_CONFIGS[targetCountry]?.name ?? targetCountry}.`
    );
    return NextResponse.json({ ok: true, embargoId: res.embargoId.toString() }, { status: 201 });
  } catch (err) {
    return handleRouteError(err, { route: "POST /api/world/diplomacy/sanctions/secondary" });
  }
}
