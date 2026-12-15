import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { assortmentProfile } from "@/lib/stores/rules/stock/assortment";
import { chainScaleEffect } from "@/lib/stores/rules/stock/chainScale";
import {
  conglomerateScopeEffect,
  scopeCostsEnabled,
} from "@/lib/stores/rules/stock/conglomerateScope";
import { buildStockStoreLedgerView } from "@/lib/stores/rules/stock/liveAdapter";
import {
  resolveRetailSectorConfig,
  type RetailSectorConfig,
} from "@/lib/stores/rules/stock/sectorConfig";
import { STORE_GOODS, type StoreGood } from "@/lib/stores/rules/stock/types";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

const storeGoodEnum = z.enum(STORE_GOODS);

export const retailSiteConfigSchema = z.object({
  range: z.array(storeGoodEnum).min(1).max(STORE_GOODS.length).optional(),
  pricingMode: z.enum(["auto", "volume_leader", "manual"]).optional(),
  basis: z.enum(["average_cost", "replacement_cost"]).optional(),
  blanketMarkup: z.number().finite().min(-0.5).max(3).optional(),
  overrides: z.record(storeGoodEnum, z.number().finite().min(-0.5).max(3)).optional(),
  lossLeader: z
    .object({
      good: storeGoodEnum,
      markup: z.number().finite().min(-0.5).max(0.5),
      featuredShare: z.number().finite().min(0.005).max(0.25),
    })
    .nullable()
    .optional(),
  autoInventory: z.boolean().optional(),
  targetCoverTurns: z.number().finite().min(1).max(16).optional(),
  targetCoverByGood: z.record(storeGoodEnum, z.number().finite().min(1).max(16)).optional(),
  opportunisticBuying: z.boolean().optional(),
});

/** GET /api/corporations/[id]/sectors/[sectorId]/retail-config */
export async function getRetailSiteConfig(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const { id, sectorId } = await params;
    if (!ObjectId.isValid(sectorId)) return errorResponse(400, "Invalid sector ID");

    const db = await getDb();
    const cfg = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { retailV2Enabled: 1, conglomerateScopeStage: 1 } }
    );
    if (cfg?.retailV2Enabled !== true) {
      return errorResponse(403, "Retail V2 is not enabled in this world");
    }
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const ceoCheck = requireCeo(resolved.corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const sectorsCol = corporateSectorsCollection(db);
    const [sector, corpSectors] = await Promise.all([
      sectorsCol.findOne(
        { _id: new ObjectId(sectorId), corporationId: resolved.corporation._id },
        {
          projection: {
            sectorType: 1,
            strategyId: 1,
            stateId: 1,
            capitalStock: 1,
            activeCapacityPercent: 1,
            retailConfig: 1,
            retailStockState: 1,
          },
        }
      ),
      sectorsCol
        .find(
          { corporationId: resolved.corporation._id, mothballed: { $ne: true } },
          { projection: { sectorType: 1, stateId: 1 } }
        )
        .toArray(),
    ]);
    if (!sector) return errorResponse(404, "Sector not found");
    if (sector.sectorType !== "retail") {
      return errorResponse(400, "Retail configuration applies only to retail sectors");
    }

    const distinctTypes = new Set(corpSectors.map((s) => s.sectorType));
    const retailStates = new Set(
      corpSectors.filter((s) => s.sectorType === "retail").map((s) => s.stateId)
    );
    const config = resolveRetailSectorConfig(sector.strategyId, sector.retailConfig);
    const assortment = assortmentProfile(config.range.length);
    const effect = conglomerateScopeEffect(distinctTypes.size);
    const scope = scopeCostsEnabled(cfg.conglomerateScopeStage)
      ? effect
      : { ...effect, runningCostDelta: 0, runningCostMultiplier: 1 };
    const chain = chainScaleEffect(retailStates.size);
    const stockLedger = sector.retailStockState?.lastLedger
      ? buildStockStoreLedgerView({
          turn: sector.retailStockState.turn,
          turnsPerDay: TURNS_PER_DAY,
          ledger: sector.retailStockState.lastLedger,
        })
      : null;

    return NextResponse.json({
      config,
      assortment,
      scope,
      chain,
      retailStockState: sector.retailStockState ?? null,
      stockLedger,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** POST /api/corporations/[id]/sectors/[sectorId]/retail-config */
export async function updateRetailSiteConfig(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/retailSiteConfig:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    if (!ObjectId.isValid(sectorId)) return errorResponse(400, "Invalid sector ID");

    const parsed = await parseJsonBody(request, retailSiteConfigSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const cfg = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { retailV2Enabled: 1 } }
    );
    if (cfg?.retailV2Enabled !== true) {
      return errorResponse(403, "Retail V2 is not enabled in this world");
    }
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const ceoCheck = requireCeo(resolved.corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const sectorsCol = corporateSectorsCollection(db);
    const sector = await sectorsCol.findOne(
      { _id: new ObjectId(sectorId), corporationId: resolved.corporation._id },
      { projection: { sectorType: 1, strategyId: 1, retailConfig: 1 } }
    );
    if (!sector) return errorResponse(404, "Sector not found");
    if (sector.sectorType !== "retail") {
      return errorResponse(400, "Retail configuration applies only to retail sectors");
    }

    const merged: RetailSectorConfig = {
      ...(sector.retailConfig ?? {}),
      ...parsed.data,
      overrides: parsed.data.overrides as Partial<Record<StoreGood, number>> | undefined,
      targetCoverByGood: parsed.data.targetCoverByGood as
        Partial<Record<StoreGood, number>> | undefined,
    };
    const normalized = resolveRetailSectorConfig(sector.strategyId, merged);
    const toStore: RetailSectorConfig = {
      range: normalized.range,
      pricingMode: normalized.pricingMode,
      basis: normalized.basis,
      blanketMarkup: normalized.blanketMarkup,
      overrides: normalized.overrides,
      lossLeader: normalized.lossLeader ?? null,
      autoInventory: normalized.autoInventory,
      ...(normalized.targetCoverTurns !== undefined
        ? { targetCoverTurns: normalized.targetCoverTurns }
        : {}),
      ...(normalized.targetCoverByGood ? { targetCoverByGood: normalized.targetCoverByGood } : {}),
      opportunisticBuying: normalized.opportunisticBuying,
    };

    await sectorsCol.updateOne(
      { _id: sector._id, corporationId: resolved.corporation._id },
      { $set: { retailConfig: toStore, updatedAt: new Date() } }
    );

    return NextResponse.json({
      success: true,
      config: normalized,
      assortment: assortmentProfile(normalized.range.length),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
