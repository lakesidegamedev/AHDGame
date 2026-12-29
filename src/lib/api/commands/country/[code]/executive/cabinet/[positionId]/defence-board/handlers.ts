// POST /api/country/[code]/executive/cabinet/[positionId]/defence-board  — post a requirement
//
// Auth: defence cabinet holder or admin, on the country's own defence seat.
//
// Errors: 400, 401, 403, 404, 409
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { getGameStateCore } from "@/lib/gameState";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import { boardPricePerLot, defenceBoardEnabled } from "@/lib/turn/defenceBoardTurn";
import { maxTechTierForPreset } from "@/lib/admin/seed/seedMilitaryUnits";
import {
  defenceBoardOffersCollection,
  listOpenBoardOffers,
} from "@/lib/db/collections/defenceBoardOffers";
import { defenceContractLotCaps } from "@/lib/military/defenceContractLimits";
import {
  BOARD_MAX_LOTS_PER_OFFER,
  BOARD_MAX_OPEN_PER_COUNTRY,
  BOARD_OFFER_LIFETIME_TURNS,
  boardBasePrice,
  manualBoardOffer,
  type ManualPostingRefusal,
} from "@/lib/military/procurementBoard/rules";
import { loadBoardLiquidity } from "@/lib/military/procurementBoard/liquidity";
import type { DefenceBoardOffer } from "@/lib/db/types/defenceBoardOffer";
import { requireDefenceHolder } from "@/lib/api/commands/country/[code]/executive/cabinet/[positionId]/defence-contracts/handlers";

interface RouteParams {
  params: Promise<{ code: string; positionId: string }>;
}

const MANUAL_POSTING_SCHEMA = z.object({
  component: z.enum(["ground", "naval", "air", "rocket", "marine", "space"]),
  lots: z.number().int().min(1).max(BOARD_MAX_LOTS_PER_OFFER),
  /** Pay for speed: a rush order is due sooner and costs more. */
  urgent: z.boolean().optional(),
});

const REFUSAL_TEXT: Record<ManualPostingRefusal, string> = {
  price: "This country has no usable defence price anchor yet, so nothing can be priced.",
  full: `The board is already holding ${BOARD_MAX_OPEN_PER_COUNTRY} postings. Let some be signed or withdrawn before adding more.`,
  quota: "This procurement window has no lots left to oblige. Wait for the next window.",
  "no-programme": "No platform for that arm is in service yet.",
};

/**
 * Post one requirement by hand.
 *
 * The automatic sweep already posts the shortfall every turn; this exists for the case the
 * ministry knows something the arsenal arithmetic does not, and wants more of one arm now.
 * It goes through the same rules as an automatic posting, so a hand-written order carries
 * the same discounted price, delivery window and standing bar as one the board wrote
 * itself. The price is not the minister's to set.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, positionId } = await params;
    const guard = await requireDefenceHolder(code, positionId);
    // The shared guard types its refusal as optional; every refusal it returns carries one.
    if ("error" in guard) {
      return guard.error ?? errorResponse(403, "Only the defence minister may post requirements.");
    }

    const rate = checkRateLimit("defence-board:" + guard.user.userId, 20, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);

    const parsed = await parseJsonBody(request, MANUAL_POSTING_SCHEMA);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { db, countryId } = guard;
    if (!(await defenceBoardEnabled(db))) {
      return errorResponse(409, "The requirements board is disabled in this world.");
    }

    const state = await getGameStateCore(db);
    const turn = state?.currentTurn ?? 1;
    const year = state?.currentYear ?? 0;
    const budget = await ensureFederalBudget(
      db,
      countryId as CountryId,
      state?.preset ?? DEFAULT_SEED_PRESET
    );
    const pricePerLot = boardPricePerLot(budget, countryId);
    const defenceLine = resolveDefenseLineFrom(budget);
    const liquidity =
      (
        await loadBoardLiquidity(db, {
          countryIds: [countryId],
          preset: state?.preset ?? DEFAULT_SEED_PRESET,
        })
      ).get(countryId) ?? null;

    const open = await listOpenBoardOffers(db, countryId);
    const result = manualBoardOffer({
      component: parsed.data.component,
      lots: parsed.data.lots,
      year,
      eraMaxGrade: maxTechTierForPreset(state?.preset ?? DEFAULT_SEED_PRESET),
      anchorPrice: pricePerLot,
      liquidity,
      urgent: parsed.data.urgent === true,
      openCount: open.length,
      outstandingLots: open.reduce((sum, offer) => sum + offer.lots, 0),
      windowLots: defenceContractLotCaps(defenceLine, boardBasePrice(pricePerLot, liquidity))
        .countryLots,
    });
    if (!result.ok) return errorResponse(409, REFUSAL_TEXT[result.reason]);

    const offer: DefenceBoardOffer = {
      _id: new ObjectId(),
      countryId: countryId as CountryId,
      programmeId: result.draft.programmeId,
      name: result.draft.name,
      component: result.draft.component,
      grade: result.draft.grade,
      lots: result.draft.lots,
      pricePerLot: result.draft.pricePerLot,
      windowTurns: result.draft.windowTurns,
      minStanding: result.draft.minStanding,
      basis: result.draft.basis,
      urgency: result.draft.urgency,
      note: result.draft.note,
      postedTurn: turn,
      expiresTurn: turn + BOARD_OFFER_LIFETIME_TURNS,
      status: "open",
    };
    await defenceBoardOffersCollection(db).insertOne(offer);

    return NextResponse.json({
      success: true,
      offerId: offer._id.toHexString(),
      name: offer.name,
      lots: offer.lots,
      pricePerLot: offer.pricePerLot,
      value: offer.lots * offer.pricePerLot,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
