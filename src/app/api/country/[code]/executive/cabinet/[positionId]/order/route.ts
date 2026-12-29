// POST /api/country/[code]/executive/cabinet/[positionId]/order
// Auth: requireAuth — must be cabinet holder or admin
// Errors: 400, 401, 403, 404
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { officeActionPool } from "@/lib/resetCabinet/actionPool";
import { mechanicsForYear, ordersForYear } from "@/lib/cabinet/rules/postCommandCabinet";
import { resolveGameYear } from "@/lib/era/era";
import { getMinisterialOrders } from "@/lib/constants/cabinetOrders";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { resolveMetricPath } from "@/lib/cabinet/resolveMetricPath";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getMinisterialOrdersCollection } from "@/lib/db/collections/cabinetSettings";
import { getGameState } from "@/lib/gameState";
import {
  computeMinisterialOrderExpiresTurn,
  expireMinisterialOrders,
  isMinisterialOrderActive,
} from "@/lib/cabinet/ministerialOrderLifecycle";
import { ObjectId } from "mongodb";
import { z } from "zod";

const orderSchema = z.object({
  orderId: z.string(),
  // National orders carry no region; the client sends `null` for them. Accept
  // null (not just undefined) so a national order validates — the turn engine
  // ignores regionId for national-scope effects anyway.
  targetRegionId: z.string().nullable().optional(),
  regionId: z.string().nullable().optional(),
});

interface RouteParams {
  params: Promise<{ code: string; positionId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { code, positionId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }

    const mechanics = getCabinetMechanics(countryId, positionId);
    if (!mechanics) {
      return errorResponse(404, "Unknown cabinet position");
    }

    const availableOrders = getMinisterialOrders(countryId, positionId);
    if (!availableOrders.length && !mechanics.emergency) {
      return errorResponse(404, "Unknown cabinet position");
    }

    const parsed = await parseJsonBody(request, orderSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const metricConfigs = [...mechanics.nationalMetrics, ...mechanics.regionalMetrics];
    // Normalize a `null` region (national orders) to `undefined` so it stores as
    // an absent regionId rather than null on the order's effect docs.
    const targetRegionId = parsed.data.targetRegionId ?? parsed.data.regionId ?? undefined;
    const emergencyOrderId = `emergency_${positionId}`;
    const orderConfig =
      parsed.data.orderId === emergencyOrderId && mechanics.emergency
        ? {
            id: emergencyOrderId,
            name: mechanics.emergency.name,
            duration: mechanics.emergency.duration,
            effects: Object.entries(mechanics.emergency.effects).map(([metric, modifier]) => ({
              metric: resolveMetricPath(metric, metricConfigs),
              modifier,
              scope: "regional" as const,
            })),
          }
        : availableOrders.find((o) => o.id === parsed.data.orderId);
    if (!orderConfig) {
      return errorResponse(400, "Invalid order ID");
    }

    // Regional-scope orders need a target region. Without one the effect is
    // dropped at turn time (the engine only applies regional effects with a
    // regionId), silently wasting a ministerial action — reject up front.
    const isRegionalOrder = orderConfig.effects.some((e) => e.scope === "regional");
    if (isRegionalOrder && !targetRegionId) {
      return errorResponse(400, "Select a target region");
    }

    const db = await getDb();
    const membersCol = getCabinetMembersCollection(db);
    const member = await membersCol.findOne({ countryId, positionId });

    // Auth: must be holder or admin
    const isHolder =
      member &&
      member.characterId &&
      auth.user.character &&
      member.characterId.toString() === auth.user.character._id.toString();
    if (!isHolder && !auth.user.isAdmin) {
      return errorResponse(403, "Only the cabinet holder or admin can issue orders");
    }

    // Shared UK pool: both offices of a dual holder spend one balance (issue
    // #2049). The legacy per-row backfill lives inside the resolver.
    const gameState = await getGameState();
    const pool = officeActionPool(db, gameState, countryId, member!);
    const actions = await pool.remaining();
    if (actions < 1) {
      return errorResponse(400, "No ministerial actions remaining");
    }

    const currentTurn = gameState?.currentTurn ?? 1;

    const ordersCol = getMinisterialOrdersCollection(db);
    await expireMinisterialOrders(db, currentTurn);

    const activeSameOrder = await ordersCol
      .find({
        countryId,
        positionId,
        orderId: orderConfig.id,
        active: true,
      })
      .toArray();
    if (activeSameOrder.some((order) => isMinisterialOrderActive(order, currentTurn))) {
      return errorResponse(409, "This order is already active for this position");
    }

    // Store the name the minister saw, which depends on the year in some countries.
    const year = gameState ? resolveGameYear(gameState) : null;
    const orderName =
      orderConfig.id === emergencyOrderId
        ? (mechanicsForYear(countryId, mechanics, year).emergency?.name ?? orderConfig.name)
        : (ordersForYear(countryId, positionId, availableOrders, year).find(
            (order) => order.id === orderConfig.id
          )?.name ?? orderConfig.name);

    // Create the order
    const effects = orderConfig.effects.map((e) => ({
      ...e,
      metric: resolveMetricPath(e.metric, metricConfigs),
      regionId: e.scope === "regional" ? targetRegionId : undefined,
    }));

    const spend = await pool.spend();
    if (!spend.ok) {
      return errorResponse(409, "No ministerial actions remaining");
    }

    try {
      await ordersCol.insertOne({
        _id: new ObjectId(),
        countryId,
        positionId,
        characterId: member!.characterId,
        orderId: orderConfig.id,
        orderName,
        effects,
        issuedAt: new Date(),
        issuedTurn: currentTurn,
        duration: orderConfig.duration,
        expiresTurn: computeMinisterialOrderExpiresTurn(currentTurn, orderConfig.duration),
        active: true,
        createdAt: new Date(),
      });
    } catch (error) {
      await pool.refund();
      throw error;
    }

    return NextResponse.json({ success: true, actionsRemaining: spend.remaining });
  } catch (error) {
    return handleRouteError(error);
  }
}
