import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCeo, resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  supplyListingActionSchema,
  supplyListingQuerySchema,
} from "@/lib/api/schemas/supplyListings";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { supplyAgreementRequiresState } from "@/lib/market/commodityMarketScope";
import { COMMODITY_LABELS, COMMODITY_TYPES } from "@/lib/constants/commodities";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { State } from "@/lib/db/types/state";
import type { SupplyListing, SupplyListingView } from "@/lib/db/types/supplyListing";
import {
  PUBLISHER_PROJECTION,
  toListingView,
  type PublisherFields,
} from "@/lib/corporations/supplyExchange/listingView";
import { REACH_SECTOR_PROJECTION } from "@/lib/corporations/supplyExchange/guards";
import {
  buyerCommodityUse,
  supplyAgreementReachProblem,
  supplyReachMessage,
} from "@/lib/corporations/supplyExchange/rules/deliveryReach";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { consumerEconomyShare } from "@/lib/market/producerMarket/consumerEconomyRules";
import { supplyListingsCollection } from "@/lib/db/repositories/supplyListings";

type Context = { params: Promise<{ id: string }> };
const privateHeaders = { "Cache-Control": "private, no-store" };
async function access(context: Context) {
  const auth = await requireBasicAuth();
  if (!auth.ok) return { ok: false as const, response: auth.response };
  const db = await getDb();
  const resolved = await resolveCorporation(db, (await context.params).id);
  if (!resolved.ok) return resolved;
  const denied = requireCeo(resolved.corporation, auth.user);
  if (denied) return { ok: false as const, response: denied };
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: {
        supplyAgreementsEnabled: 1,
        producerConsumerEconomyStage: 1,
        producerConsumerEconomyStartTurn: 1,
      },
    }
  );
  if (!config?.supplyAgreementsEnabled)
    return {
      ok: false as const,
      response: errorResponse(403, "Supply agreements are not enabled."),
    };
  return { ok: true as const, db, corp: resolved.corporation, userId: auth.user.userId, config };
}

/** Read only public advertisements, never private supply agreements. */
export async function GET(request: Request, context: Context) {
  try {
    const a = await access(context);
    if (!a.ok) return a.response;
    const url = new URL(request.url);
    const query = supplyListingQuerySchema.safeParse({
      commodity: url.searchParams.get("commodity") ?? undefined,
      page: url.searchParams.get("page") ?? 0,
    });
    if (!query.success) return errorResponse(400, "Invalid listing filter");
    const turn = await getCurrentTurn(a.db);
    const collection = supplyListingsCollection(a.db);
    const [rows, own, viewerSectors] = await Promise.all([
      collection
        .find({
          expiresAtTurn: { $gt: turn },
          commodity: query.data.commodity ?? { $in: [...COMMODITY_TYPES] },
        })
        .sort({ updatedAt: -1, _id: 1 })
        .skip(query.data.page * 30)
        .limit(31)
        .toArray(),
      collection
        .find({ corporationId: a.corp._id, expiresAtTurn: { $gt: turn } })
        .limit(10)
        .toArray(),
      corporateSectorsCollection(a.db)
        .find({ corporationId: a.corp._id }, { projection: REACH_SECTOR_PROJECTION })
        .toArray(),
    ]);
    const corps = await corporationsCollection(a.db)
      .find({ _id: { $in: [...rows, ...own].map((row) => row.corporationId) } })
      .project<PublisherFields>(PUBLISHER_PROJECTION)
      .toArray();
    const byId = new Map(corps.map((c) => [c._id.toString(), c]));
    const viewer = new Set([a.corp._id.toString()]);
    // Taking a sell offer makes this corporation the buyer. Say up front when
    // its plants could never receive the goods instead of failing at take.
    const unreachableReason = (row: SupplyListing): string | undefined => {
      if (row.side !== "sell" || row.corporationId.equals(a.corp._id)) return undefined;
      const problem = supplyAgreementReachProblem({
        commodity: row.commodity,
        stateId: row.stateId,
        buyerUse: buyerCommodityUse(
          viewerSectors,
          row.commodity,
          turn,
          consumerEconomyShare(
            a.config?.producerConsumerEconomyStage,
            a.config?.producerConsumerEconomyStartTurn,
            turn
          )
        ),
      });
      return problem
        ? supplyReachMessage(problem, {
            commodityLabel: COMMODITY_LABELS[row.commodity],
            readerIsBuyer: true,
          })
        : undefined;
    };
    const serialize = (row: SupplyListing): SupplyListingView | null => {
      const view = toListingView(row, byId.get(row.corporationId.toString()), viewer);
      const reason = view ? unreachableReason(row) : undefined;
      return view && reason ? { ...view, unreachableReason: reason } : view;
    };
    return NextResponse.json(
      {
        listings: rows.slice(0, 30).map(serialize).filter(Boolean),
        ownListings: own.map(serialize).filter(Boolean),
        hasMore: rows.length > 30,
        currentTurn: turn,
      },
      { headers: privateHeaders }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Publish or withdraw a bounded advertisement; neither action creates a contract. */
export async function POST(request: Request, context: Context) {
  try {
    const a = await access(context);
    if (!a.ok) return a.response;
    const guard = await requireCorporationActionsEnabled(a.db);
    if (guard) return guard;
    const limit = checkRateLimit(`supply-listings:${a.userId}`, 20, 60000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, supplyListingActionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const body = parsed.data;
    const id = `${a.corp._id}:${body.slot}`;
    const collection = supplyListingsCollection(a.db);
    if (body.action === "withdraw") {
      await collection.deleteOne({ _id: id, corporationId: a.corp._id });
      return NextResponse.json({ success: true }, { headers: privateHeaders });
    }
    const stateId = supplyAgreementRequiresState(body.commodity) ? body.stateId : undefined;
    if (
      stateId &&
      !(await statesCollection(a.db).findOne({ _id: stateId }, { projection: { _id: 1 } }))
    )
      return errorResponse(400, "Unknown fulfillment state");
    const turn = await getCurrentTurn(a.db);
    const row: SupplyListing = {
      _id: id,
      corporationId: a.corp._id,
      publishedByUserId: a.userId,
      slot: body.slot,
      side: body.side,
      commodity: body.commodity,
      ...(stateId ? { stateId } : {}),
      volumeCap: body.volumeCap,
      pricePremium: body.pricePremium,
      ...(body.durationTurns != null ? { durationTurns: body.durationTurns } : {}),
      expiresAtTurn: turn + body.validForTurns,
      updatedAt: new Date(),
    };
    try {
      await collection.replaceOne(
        { _id: id, corporationId: a.corp._id, expiresAtTurn: { $lte: turn } },
        row,
        { upsert: true }
      );
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === 11000) {
        return errorResponse(
          409,
          "This offer slot is already occupied. Refresh the board before publishing."
        );
      }
      throw error;
    }
    return NextResponse.json({ success: true }, { headers: privateHeaders });
  } catch (error) {
    return handleRouteError(error);
  }
}
