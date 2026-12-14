/**
 * Shell loader for live BOM build pricing and the 24-turn ramp.
 *
 * Reuses already-loaded `gameConfig` or `commodityPrices` when provided so
 * hot turn/detail paths add zero extra MongoDB reads.
 */
import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import {
  CAPEX_BOM_COMMODITIES,
  resolveCapexLivePriceMap,
  resolveLiveCapexBomShare,
  sectorBomLivePriceIndex,
} from "@/lib/corporations/rules/capexBom";

export type CapexLiveBomConfig = Pick<
  GameConfig,
  "capexLiveBomStage" | "capexLiveBomStartTurn" | "materialCapexStage"
>;

export type CapexLivePriceDoc = {
  commodity: CommodityType;
  basePrice?: number | null;
  globalPrice?: number | null;
  nationalPrices?: Record<string, number> | null;
};

export interface CapexLiveBomContext {
  liveBomShare: number;
  materialCapexEnabled: boolean;
  livePrices: Partial<Record<CommodityType, number>>;
  liveBomPriceIndexOf: (sectorType: OperatingSectorType) => number;
}

/** Loads (or reuses) live BOM pricing state for one host country at `currentTurn`. */
export async function loadCapexLiveBomContext(
  db: Db,
  input: {
    currentTurn: number;
    eraUnitScale: number;
    countryId: string | null | undefined;
    gameConfig?: CapexLiveBomConfig | null;
    commodityPrices?: readonly CapexLivePriceDoc[] | null;
  }
): Promise<CapexLiveBomContext> {
  const [config, priceDocs] = await Promise.all([
    input.gameConfig !== undefined
      ? Promise.resolve(input.gameConfig)
      : gameConfigCollection<CapexLiveBomConfig & { _id: string }>(db).findOne(
          { _id: "default" },
          {
            projection: {
              capexLiveBomStage: 1,
              capexLiveBomStartTurn: 1,
              materialCapexStage: 1,
            },
          }
        ),
    input.commodityPrices !== undefined
      ? Promise.resolve(input.commodityPrices ?? [])
      : commodityPricesCollection(db)
          .find(
            { commodity: { $in: [...CAPEX_BOM_COMMODITIES] } },
            { projection: { commodity: 1, basePrice: 1, globalPrice: 1, nationalPrices: 1 } }
          )
          .toArray(),
  ]);

  const materialCapexEnabled =
    typeof config?.materialCapexStage === "number" &&
    Number.isFinite(config.materialCapexStage) &&
    config.materialCapexStage >= 1;
  const liveBomShare = materialCapexEnabled
    ? 1
    : resolveLiveCapexBomShare(config, input.currentTurn);
  const livePrices = resolveCapexLivePriceMap(priceDocs, input.countryId, input.eraUnitScale);
  return {
    liveBomShare,
    materialCapexEnabled,
    livePrices,
    liveBomPriceIndexOf: (sectorType) =>
      sectorBomLivePriceIndex(sectorType, livePrices, input.eraUnitScale),
  };
}
